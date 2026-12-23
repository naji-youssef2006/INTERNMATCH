/**
 * Imports idempotents (section 13.2). Exécutés côté serveur avec la clé service.
 * Chaque import lit l'état existant, n'insère que le nouveau et produit un rapport.
 */
import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeKey } from "./normalize";
import { mapMegaCatalog, mapOfficialCatalog } from "../certifications/catalog-import";
import { fail, newReport, type ImportReport } from "./report";
import {
  companyKey, COMPANY_SOURCE, dedupeAliases, mapCompanies, mapCustomSkills, mapEscoSkills,
  mapEvidenceRules, mapInstitutions, type AliasRow, type Row,
} from "./mappers";

const BATCH = 500;

export function readCsv(file: string): Row[] {
  return parse(fs.readFileSync(file), { columns: true, bom: true, skip_empty_lines: true, trim: false }) as Row[];
}

/** Cherche un fichier dans les dossiers de données (data/ puis seed_data/). */
export function findFile(dirs: string[], names: string[]): string | null {
  for (const d of dirs) for (const n of names) {
    const p = path.join(d, n);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function fetchAll<T>(db: SupabaseClient, table: string, columns: string, filter?: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from(table).select(columns).range(from, from + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw new Error(`${table} : ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) return out;
  }
}

async function insertBatches(db: SupabaseClient, table: string, rows: object[], report: ImportReport, onConflict?: string) {
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const q = onConflict
      ? db.from(table).upsert(chunk, { onConflict, ignoreDuplicates: true })
      : db.from(table).insert(chunk);
    const { error } = await q;
    if (error) fail(report, { line: null, reason: `${table} lot ${i / BATCH + 1} : ${error.message}` });
    else report.inserted += chunk.length;
  }
}

function missing(name: string, expected: string[]): ImportReport {
  const r = newReport(name, null);
  r.notes.push(`fichier absent (${expected.join(" ou ")}) : import non effectué`);
  return r;
}

/* ------------------------------------------------------------------------- */

export async function importInstitutions(db: SupabaseClient, dirs: string[]) {
  const names = ["etablissements_maroc.csv"];
  const file = findFile(dirs, names);
  if (!file) return missing("institutions", names);
  const r = newReport("institutions", file);
  const rows = readCsv(file);
  r.read = rows.length;
  const existing = new Set((await fetchAll<{ etablissement_id: string }>(db, "institutions", "etablissement_id")).map((x) => x.etablissement_id));
  const toInsert = mapInstitutions(rows, existing, r);
  await insertBatches(db, "institutions", toInsert, r, "etablissement_id");
  return r;
}

export async function importCompanies(db: SupabaseClient, dirs: string[]) {
  const names = ["entreprises_maroc_brut.csv"];
  const file = findFile(dirs, names);
  if (!file) return missing("companies", names);
  const r = newReport("companies", file);
  const rows = readCsv(file);
  r.read = rows.length;
  const existing = await fetchAll<{ name: string; city: string | null }>(db, "companies", "name, city", (q) => q.eq("source", COMPANY_SOURCE));
  const keys = new Set(existing.map((c) => companyKey(c.name, c.city)));
  const toInsert = mapCompanies(rows, keys, r);
  await insertBatches(db, "companies", toInsert, r);
  r.notes.push("données 2019 partielles : autocomplétion seulement, verified_by_admin = false");
  return r;
}

async function insertAliases(db: SupabaseClient, aliases: AliasRow[], r: ImportReport) {
  const existing = await fetchAll<{ skill_id: string; alias: string }>(db, "skill_aliases", "skill_id, alias");
  const have = new Set(existing.map((a) => `${a.skill_id}|${a.alias}`));
  const fresh = dedupeAliases(aliases).filter((a) => !have.has(`${a.skill_id}|${a.alias}`));
  const ar = newReport("alias", null);
  await insertBatches(db, "skill_aliases", fresh, ar, "skill_id,alias");
  r.notes.push(`alias : ${ar.inserted} ajoutés, ${aliases.length - fresh.length} déjà présents`);
  r.errors += ar.errors;
  r.errorDetails.push(...ar.errorDetails);
}

export async function importEscoSkills(db: SupabaseClient, dirs: string[]) {
  const names = ["esco_skills_it_finance_fr.csv"];
  const file = findFile(dirs, names);
  if (!file) return missing("skills_esco", names);
  const r = newReport("skills_esco", file);
  const rows = readCsv(file);
  r.read = rows.length;
  const { skills, aliases } = mapEscoSkills(rows, r);
  const existing = new Set((await fetchAll<{ skill_id: string }>(db, "skills", "skill_id")).map((s) => s.skill_id));
  const fresh = skills.filter((s) => !existing.has(s.skill_id));
  r.skipped += skills.length - fresh.length;
  if (skills.length !== fresh.length) r.notes.push(`${skills.length - fresh.length} compétences déjà en base`);
  await insertBatches(db, "skills", fresh, r, "skill_id");
  await insertAliases(db, aliases, r);
  return r;
}

export async function importCustomSkills(db: SupabaseClient, dirs: string[]) {
  // Seule la version v2 (12 catégories) est importée : section 13.1.
  const names = ["tech_skills_custom_v2.csv"];
  const file = findFile(dirs, names);
  if (!file) {
    const r = missing("skills_custom", names);
    if (findFile(dirs, ["tech_skills_custom.csv"])) r.notes.push("tech_skills_custom.csv (v1, 6 catégories) volontairement ignoré");
    return r;
  }
  const r = newReport("skills_custom", file);
  const rows = readCsv(file);
  r.read = rows.length;
  const esco = await fetchAll<{ skill_id: string; label: string }>(db, "skills", "skill_id, label", (q) => q.eq("source", "esco"));
  const escoByLabel = new Map(esco.map((s) => [normalizeKey(s.label), s.skill_id]));
  const { skills, aliases } = mapCustomSkills(rows, escoByLabel, r);
  const existing = new Set((await fetchAll<{ skill_id: string }>(db, "skills", "skill_id")).map((s) => s.skill_id));
  const fresh = skills.filter((s) => !existing.has(s.skill_id));
  r.skipped += skills.length - fresh.length;
  await insertBatches(db, "skills", fresh, r, "skill_id");
  await insertAliases(db, aliases, r);
  return r;
}

export async function importEvidenceRules(db: SupabaseClient, seedDir: string) {
  const file = path.join(seedDir, "skill_evidence_rules.csv");
  const r = newReport("skill_evidence_rules", file);
  const rows = readCsv(file);
  r.read = rows.length;
  const [skills, aliases] = await Promise.all([
    fetchAll<{ skill_id: string; label: string }>(db, "skills", "skill_id, label"),
    fetchAll<{ skill_id: string; alias: string }>(db, "skill_aliases", "skill_id, alias"),
  ]);
  const byName = new Map<string, string>();
  // Les alias d'abord, puis les labels (prioritaires).
  for (const a of aliases) byName.set(normalizeKey(a.alias), a.skill_id);
  for (const s of skills) byName.set(normalizeKey(s.label), s.skill_id);
  const mapped = mapEvidenceRules(rows, byName, r);
  const existing = await fetchAll<{ skill_id: string; signal_type: string; pattern: string }>(db, "skill_evidence_rules", "skill_id, signal_type, pattern");
  const have = new Set(existing.map((e) => `${e.skill_id}|${e.signal_type}|${e.pattern}`));
  const fresh = mapped.filter((m) => !have.has(`${m.skill_id}|${m.signal_type}|${m.pattern}`));
  r.skipped += mapped.length - fresh.length;
  await insertBatches(db, "skill_evidence_rules", fresh, r, "skill_id,signal_type,pattern");
  return r;
}

/**
 * Catalogue de certifications. Format officiel si présent, sinon fichier provisoire « mega ».
 * Idempotent : n'insère que les émetteurs, certifications, alias et liens absents.
 */
export async function importCertificationCatalog(db: SupabaseClient, dirs: string[]) {
  const officialCatalog = findFile(dirs, ["certification_catalog.csv"]);
  const officialIssuers = findFile(dirs, ["certification_issuers.csv"]);
  const mega = findFile(dirs, ["catalogue_it_certifications_mega.csv"]);
  const file = officialCatalog && officialIssuers ? officialCatalog : mega;
  if (!file) return missing("certifications", ["certification_catalog.csv + certification_issuers.csv", "catalogue_it_certifications_mega.csv"]);
  const r = newReport("certifications", file);

  const [skills, skillAliases] = await Promise.all([
    fetchAll<{ skill_id: string; label: string }>(db, "skills", "skill_id, label"),
    fetchAll<{ skill_id: string; alias: string }>(db, "skill_aliases", "skill_id, alias"),
  ]);
  const skillByName = new Map<string, string>();
  for (const a of skillAliases) skillByName.set(normalizeKey(a.alias), a.skill_id);
  for (const s of skills) skillByName.set(normalizeKey(s.label), s.skill_id);

  let bundle;
  if (file === officialCatalog) {
    const certRows = readCsv(officialCatalog!);
    r.read = certRows.length;
    bundle = mapOfficialCatalog(readCsv(officialIssuers!), certRows, skillByName, r);
  } else {
    const rows = readCsv(mega!);
    r.read = rows.length;
    r.notes.push("format provisoire (fichier mega) : catégories mappées vers les 12 catégories de la section 7.1");
    bundle = mapMegaCatalog(rows, skillByName, r);
  }

  const [existingIssuers, existingCerts, existingAliases, existingLinks] = await Promise.all([
    fetchAll<{ issuer_id: string }>(db, "certification_issuers", "issuer_id"),
    fetchAll<{ cert_id: string }>(db, "certification_catalog", "cert_id"),
    fetchAll<{ cert_id: string; alias: string }>(db, "certification_aliases", "cert_id, alias"),
    fetchAll<{ cert_id: string; skill_id: string }>(db, "certification_skills", "cert_id, skill_id"),
  ]);
  const haveIssuer = new Set(existingIssuers.map((x) => x.issuer_id));
  const haveCert = new Set(existingCerts.map((x) => x.cert_id));
  const haveAlias = new Set(existingAliases.map((x) => `${x.cert_id}|${x.alias}`));
  const haveLink = new Set(existingLinks.map((x) => `${x.cert_id}|${x.skill_id}`));

  const sub = (name: string) => newReport(name, null);
  const ir = sub("issuers");
  await insertBatches(db, "certification_issuers", bundle.issuers.filter((i) => !haveIssuer.has(i.issuer_id)), ir, "issuer_id");
  const freshCerts = bundle.certs.filter((c) => !haveCert.has(c.cert_id));
  r.skipped += bundle.certs.length - freshCerts.length;
  await insertBatches(db, "certification_catalog", freshCerts, r, "cert_id");
  const ar = sub("aliases");
  await insertBatches(db, "certification_aliases", bundle.aliases.filter((a) => !haveAlias.has(`${a.cert_id}|${a.alias}`)), ar, "cert_id,alias");
  const sr = sub("skills");
  await insertBatches(db, "certification_skills", bundle.skills.filter((s) => !haveLink.has(`${s.cert_id}|${s.skill_id}`)), sr, "cert_id,skill_id");

  for (const x of [ir, ar, sr]) {
    r.errors += x.errors;
    r.errorDetails.push(...x.errorDetails);
  }
  r.notes.push(`émetteurs : ${ir.inserted} ajoutés · alias : ${ar.inserted} ajoutés · liens compétences : ${sr.inserted} ajoutés`);
  const unknown = [...bundle.unknownSkillLabels].sort((a, b) => b[1] - a[1]);
  if (unknown.length) {
    r.notes.push(`${unknown.length} étiquette(s) de compétence inconnue(s), non créées (détail dans le JSON)`);
    r.skippedDetails.push(...unknown.map(([label, n]) => ({ line: null, key: label, reason: `compétence inconnue (${n} certification(s))` })));
  }
  return r;
}

/** Écrit le rapport JSON détaillé dans reports/ et renvoie son chemin. */
export function writeReport(reports: ImportReport[], outDir = "reports"): string {
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `import-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify(reports, null, 2), "utf8");
  return file;
}
