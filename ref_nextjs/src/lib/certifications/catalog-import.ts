/**
 * Transformation pure des fichiers de catalogue en lignes certification_* (section 13.2).
 * Deux formats :
 *  - officiel (à venir) : certification_issuers.csv + certification_catalog.csv, colonnes de la section 12
 *    + colonnes `aliases` et `skills` séparées par « | » ;
 *  - provisoire : catalogue_it_certifications_mega.csv (catégories propres au fichier, mappées ci-dessous).
 * Toute étiquette de compétence inconnue est signalée dans le rapport, jamais créée.
 */
import { normalizeKey, slugify, splitList } from "../import/normalize";
import { CATEGORY_IDS, type Row } from "../import/mappers";
import { fail, skip, type ImportReport } from "../import/report";
import { EXAM_TYPES, LEVELS, type ExamType, type Level } from "./labels";
import { splitCertCode } from "./match";

export type IssuerRow = {
  issuer_id: string; name: string; issuer_type: string | null; country: string | null; website: string | null;
  top_for_categories: string[]; verification_method: string | null;
};
export type CatalogRow = {
  cert_id: string; issuer_id: string; name: string; code: string | null; category_id: string;
  subcategory: string | null; level: Level | null; exam_type: ExamType | null; default_tier: 1 | 2 | 3;
  status: string; review_status: "validated"; notes: string | null;
};
export type CertAliasRow = { cert_id: string; alias: string };
export type CertSkillRow = { cert_id: string; skill_id: string };
export type CatalogBundle = {
  issuers: IssuerRow[]; certs: CatalogRow[]; aliases: CertAliasRow[]; skills: CertSkillRow[];
  unknownSkillLabels: Map<string, number>;
};

const lineOf = (i: number) => i + 2;
const empty = (v: string | undefined) => (v ?? "").trim() || null;

/* --------------------------- Mapping du fichier « mega » --------------------------- */

const NETWORK_RE = /network|réseau|routing|switch|wireless|wi-?fi|sd-?wan|ccna|ccnp|ccie|jncia|mikrotik|aruba|ubiquiti/i;

/** Catégories du fichier mega -> 12 catégories de la section 7.1. */
export function mapMegaCategory(category: string, subDomain: string, name: string): { id: string | null; ambiguous: boolean } {
  switch (category.trim()) {
    case "Cloud": return { id: "cloud", ambiguous: false };
    case "Data": return { id: "data", ambiguous: false };
    case "AI": return { id: "ai_ml", ambiguous: false };
    case "Cybersecurity": return { id: "cybersecurity", ambiguous: false };
    case "Software Engineering": return { id: "software_development", ambiguous: false };
    case "DevOps": return { id: "devops_platform", ambiguous: false };
    case "Telecommunications": return { id: "networks_telecom", ambiguous: false };
    case "Enterprise Apps & ERP": return { id: "business_systems", ambiguous: false };
    case "Product & Project Management": return { id: "it_management_governance", ambiguous: false };
    case "Systems & Networking":
      return { id: NETWORK_RE.test(`${subDomain} ${name}`) ? "networks_telecom" : "systems_infrastructure", ambiguous: false };
    case "Embedded & IoT": return { id: "software_development", ambiguous: true };
    case "General / Multi-Domain": return { id: "software_development", ambiguous: true };
    default: return { id: null, ambiguous: true };
  }
}

/** level_hint libre -> niveau contrôlé (ordre des règles significatif). */
export function mapLevelHint(hint: string): Level | null {
  const h = hint.trim();
  if (!h) return null;
  if (/student/i.test(h)) return "fondamental";
  if (/expert|master/i.test(h)) return "expert";
  if (/special/i.test(h)) return "specialite";
  if (/professional|advanced|senior|manager|consultant|architect|auditor|lead|sre|belt/i.test(h)) return "professionnel";
  if (/associate|practitioner|developer|administrator|engineer|intermediate|junior|analyst|product owner|implementer/i.test(h)) return "associate";
  if (/found|fundamental|entry|core|course|certificat|mooc|badge|academic|track|path|curriculum|nanodegree|skill|accredit|governance|risk|practice/i.test(h)) return "fondamental";
  return null;
}

const LAB_RE = /\b(CKA|CKAD|CKS|OSCP|OSEP|OSWE|OSED|RHCSA|RHCE|PNPT|CPTS|eJPT|eCPPT)\b|practical|hands-on|performance-based/i;

export function mapEvaluation(evaluation: string, name: string): ExamType | null {
  const e = normalizeKey(evaluation);
  if (e.startsWith("examen")) return LAB_RE.test(name) ? "lab_practical" : "proctored_exam";
  if (e.startsWith("cours avec")) return "course_with_assessment";
  if (e.startsWith("cours")) return "course_only";
  return null;
}

export function mapTier(value: string): 1 | 2 | 3 {
  const m = /([123])/.exec(value);
  return m ? (Number(m[1]) as 1 | 2 | 3) : 3;
}

export const certIdFor = (name: string) => slugify(name).slice(0, 100);
export const issuerIdFor = (name: string) => slugify(name).slice(0, 80) || "other";

function aliasesFor(certId: string, name: string, code: string | null, extra: string[]): CertAliasRow[] {
  const base = splitCertCode(name).base;
  const out = new Map<string, CertAliasRow>();
  for (const a of [base !== name ? base : null, code, ...extra]) {
    if (a && a.length >= 3 && normalizeKey(a) !== normalizeKey(name)) out.set(a, { cert_id: certId, alias: a });
  }
  return [...out.values()];
}

function resolveSkills(
  certId: string, labels: string[], skillByName: Map<string, string>, unknown: Map<string, number>,
): CertSkillRow[] {
  const out = new Map<string, CertSkillRow>();
  for (const l of labels) {
    const id = skillByName.get(normalizeKey(l));
    if (id) out.set(id, { cert_id: certId, skill_id: id });
    else unknown.set(l, (unknown.get(l) ?? 0) + 1);
  }
  return [...out.values()];
}

export function mapMegaCatalog(rows: Row[], skillByName: Map<string, string>, report: ImportReport): CatalogBundle {
  const issuers = new Map<string, IssuerRow>();
  const certs: CatalogRow[] = [];
  const aliases: CertAliasRow[] = [];
  const skills: CertSkillRow[] = [];
  const unknownSkillLabels = new Map<string, number>();
  const seen = new Set<string>();
  const ambiguous: string[] = [];

  rows.forEach((r, i) => {
    const name = empty(r.certification_name);
    const issuerName = empty(r.source_issuer);
    if (!name || !issuerName) return fail(report, { line: lineOf(i), reason: "certification_name ou source_issuer manquant" });
    const cat = mapMegaCategory(r.category ?? "", r.sub_domain ?? "", name);
    if (!cat.id) return fail(report, { line: lineOf(i), key: name, reason: `catégorie non mappée : ${r.category}` });
    if (cat.ambiguous) ambiguous.push(name);

    const certId = certIdFor(name);
    if (seen.has(certId)) return skip(report, { line: lineOf(i), key: certId, reason: "doublon dans le fichier" });
    seen.add(certId);

    const issuerId = issuerIdFor(issuerName);
    if (!issuers.has(issuerId)) {
      issuers.set(issuerId, {
        issuer_id: issuerId, name: issuerName, issuer_type: empty(r.source_type), country: null, website: null,
        top_for_categories: [], verification_method: null,
      });
    }
    const examType = mapEvaluation(r.evaluation_type ?? "", name);
    const tier = mapTier(r.suggested_hr_tier ?? "");
    // Émetteur « de référence » d'une catégorie : au moins un examen de tier 1 dans cette catégorie.
    const issuer = issuers.get(issuerId)!;
    if (tier === 1 && (examType === "proctored_exam" || examType === "lab_practical") && !issuer.top_for_categories.includes(cat.id)) {
      issuer.top_for_categories.push(cat.id);
    }

    const { code } = splitCertCode(name);
    certs.push({
      cert_id: certId, issuer_id: issuerId, name, code, category_id: cat.id, subcategory: empty(r.sub_domain),
      level: mapLevelHint(r.level_hint ?? ""), exam_type: examType, default_tier: tier,
      status: cat.ambiguous ? "a_verifier" : "actif", review_status: "validated",
      notes: cat.ambiguous ? `catégorie d'origine : ${r.category}` : null,
    });
    aliases.push(...aliasesFor(certId, name, code, []));
    skills.push(...resolveSkills(certId, splitList(r.keywords, ","), skillByName, unknownSkillLabels));
  });

  for (const i of issuers.values()) i.top_for_categories.sort();
  if (ambiguous.length) report.notes.push(`${ambiguous.length} certification(s) au mapping de catégorie incertain (statut a_verifier)`);
  return { issuers: [...issuers.values()], certs, aliases, skills, unknownSkillLabels };
}

/* --------------------------- Format officiel (section 13.1) --------------------------- */

export function mapOfficialCatalog(
  issuerRows: Row[], certRows: Row[], skillByName: Map<string, string>, report: ImportReport,
): CatalogBundle {
  const cats = new Set<string>(CATEGORY_IDS);
  const issuers: IssuerRow[] = [];
  const issuerIds = new Set<string>(["other"]);
  issuerRows.forEach((r, i) => {
    const id = empty(r.issuer_id);
    const name = empty(r.name);
    if (!id || !name) return fail(report, { line: lineOf(i), reason: "issuer_id ou name manquant (émetteurs)" });
    if (issuerIds.has(id) && id !== "other") return skip(report, { line: lineOf(i), key: id, reason: "émetteur en doublon" });
    issuerIds.add(id);
    issuers.push({
      issuer_id: id, name, issuer_type: empty(r.issuer_type), country: empty(r.country), website: empty(r.website),
      top_for_categories: splitList(r.top_for_categories).filter((c) => cats.has(c)),
      verification_method: empty(r.verification_method),
    });
  });

  const certs: CatalogRow[] = [];
  const aliases: CertAliasRow[] = [];
  const skills: CertSkillRow[] = [];
  const unknownSkillLabels = new Map<string, number>();
  const seen = new Set<string>();
  certRows.forEach((r, i) => {
    const id = empty(r.cert_id);
    const name = empty(r.name);
    const issuerId = empty(r.issuer_id);
    const category = empty(r.category_id);
    if (!id || !name || !issuerId || !category) return fail(report, { line: lineOf(i), reason: "cert_id, name, issuer_id ou category_id manquant" });
    if (!cats.has(category)) return fail(report, { line: lineOf(i), key: id, reason: `catégorie inconnue : ${category}` });
    if (!issuerIds.has(issuerId)) return fail(report, { line: lineOf(i), key: id, reason: `émetteur inconnu : ${issuerId}` });
    if (seen.has(id)) return skip(report, { line: lineOf(i), key: id, reason: "doublon dans le fichier" });
    seen.add(id);
    const level = empty(r.level);
    const exam = empty(r.exam_type);
    if (level && !(LEVELS as readonly string[]).includes(level)) return fail(report, { line: lineOf(i), key: id, reason: `niveau invalide : ${level}` });
    if (exam && !(EXAM_TYPES as readonly string[]).includes(exam)) return fail(report, { line: lineOf(i), key: id, reason: `exam_type invalide : ${exam}` });
    certs.push({
      cert_id: id, issuer_id: issuerId, name, code: empty(r.code), category_id: category, subcategory: empty(r.subcategory),
      level: level as Level | null, exam_type: exam as ExamType | null, default_tier: mapTier(r.default_tier ?? "3"),
      status: empty(r.status) ?? "actif", review_status: "validated", notes: empty(r.notes),
    });
    aliases.push(...aliasesFor(id, name, empty(r.code), splitList(r.aliases)));
    skills.push(...resolveSkills(id, splitList(r.skills), skillByName, unknownSkillLabels));
  });
  return { issuers, certs, aliases, skills, unknownSkillLabels };
}
