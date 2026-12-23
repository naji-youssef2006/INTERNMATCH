/**
 * Transformation pure des lignes CSV en lignes de base (section 13.2).
 * Aucune dépendance réseau : tout est testé unitairement.
 */
import { emptyToNull, escoSkillId, normalizeKey, slugify, splitList, toIntOrNull } from "./normalize";
import { fail, skip, type ImportReport } from "./report";

export type Row = Record<string, string>;

export const CATEGORY_IDS = [
  "software_development", "data", "ai_ml", "cloud", "devops_platform", "systems_infrastructure",
  "networks_telecom", "cybersecurity", "it_management_governance", "business_systems",
  "finance_audit_risk", "languages",
] as const;

// Ligne 1 = en-tête : la première ligne de données est la ligne 2 du fichier.
const lineOf = (i: number) => i + 2;

/* ----------------------------- Établissements ----------------------------- */

export type InstitutionRow = {
  etablissement_id: string; nom: string; nom_ar: string | null; abreviation: string | null;
  type: string; secteur: string | null; ville: string | null; region: string | null; province: string | null;
  universite_tutelle: string | null; effectif_2023_2024: number | null; domaine: string | null;
  pertinence_it: string; pertinence_finance_gestion: string | null; reconnaissance_etat: string | null;
  site_web: string | null; adresse: string | null; telephone: string | null; fiabilite: string | null;
  source: string | null; notes: string | null;
};

export function mapInstitutions(rows: Row[], existingIds: Set<string>, report: ImportReport): InstitutionRow[] {
  const out: InstitutionRow[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const id = (r.etablissement_id ?? "").trim();
    if (!id || !emptyToNull(r.nom) || !emptyToNull(r.type)) {
      return fail(report, { line: lineOf(i), key: id, reason: "etablissement_id, nom ou type manquant" });
    }
    const pit = (r.pertinence_it ?? "").trim();
    if (!["core", "related", ""].includes(pit)) {
      return fail(report, { line: lineOf(i), key: id, reason: `pertinence_it invalide : ${pit}` });
    }
    if (seen.has(id)) return skip(report, { line: lineOf(i), key: id, reason: "doublon dans le fichier" });
    seen.add(id);
    if (existingIds.has(id)) return skip(report, { line: lineOf(i), key: id, reason: "déjà en base" });
    out.push({
      etablissement_id: id,
      nom: r.nom.trim(),
      nom_ar: emptyToNull(r.nom_ar),
      abreviation: emptyToNull(r.abreviation),
      type: r.type.trim(),
      secteur: emptyToNull(r.secteur),
      ville: emptyToNull(r.ville),
      region: emptyToNull(r.region),
      province: emptyToNull(r.province),
      universite_tutelle: emptyToNull(r.universite_tutelle),
      effectif_2023_2024: toIntOrNull(r.effectif_2023_2024),
      domaine: emptyToNull(r.domaine),
      pertinence_it: pit,
      pertinence_finance_gestion: emptyToNull(r.pertinence_finance_gestion),
      reconnaissance_etat: emptyToNull(r.reconnaissance_etat),
      site_web: emptyToNull(r.site_web),
      adresse: emptyToNull(r.adresse),
      telephone: emptyToNull(r.telephone),
      fiabilite: emptyToNull(r.fiabilite),
      source: emptyToNull(r.source),
      notes: emptyToNull(r.notes),
    });
  });
  return out;
}

/* ------------------------------- Entreprises ------------------------------ */

export const COMPANY_SOURCE = "feismo_2019";

export type CompanyRow = {
  name: string; city: string | null; raw_domain: string | null; phone: string | null;
  it_probable: string | null; source: string; verified_by_admin: false;
};

/** Clé de dédoublonnage : nom + ville normalisés. */
export function companyKey(name: string, city: string | null | undefined): string {
  return `${normalizeKey(name)}|${normalizeKey(city)}`;
}

export function mapCompanies(rows: Row[], existingKeys: Set<string>, report: ImportReport): CompanyRow[] {
  const out: CompanyRow[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const name = emptyToNull(r.entreprise);
    if (!name) return fail(report, { line: lineOf(i), reason: "nom d'entreprise vide" });
    const city = emptyToNull(r.ville);
    const key = companyKey(name, city);
    if (seen.has(key)) return skip(report, { line: lineOf(i), key, reason: "doublon dans le fichier" });
    seen.add(key);
    if (existingKeys.has(key)) return skip(report, { line: lineOf(i), key, reason: "déjà en base" });
    out.push({
      name,
      city,
      raw_domain: emptyToNull(r.domaine_brut),
      phone: emptyToNull(r.tel), // jamais exposé côté client (privilèges colonne, migration 0002)
      it_probable: emptyToNull(r.it_probable),
      source: COMPANY_SOURCE,
      verified_by_admin: false,
    });
  });
  return out;
}

/* ------------------------------- Compétences ------------------------------ */

export type SkillRow = {
  skill_id: string; label: string; esco_uri: string | null; category_id: string | null;
  kind: string | null; source: "esco" | "custom"; tier: string | null; description: string | null;
  review_status: "validated";
};
export type AliasRow = { skill_id: string; alias: string; lang: string };

/** ESCO : seulement tier = core, skill_id = 'esco:' + dernier segment de l'URI. */
export function mapEscoSkills(rows: Row[], report: ImportReport): { skills: SkillRow[]; aliases: AliasRow[] } {
  const skills: SkillRow[] = [];
  const aliases: AliasRow[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const tier = (r.tier ?? "").trim();
    if (tier !== "core") return skip(report, { line: lineOf(i), reason: `tier=${tier || "vide"} (seul core est importé)` });
    const uri = emptyToNull(r.esco_uri);
    const label = emptyToNull(r.label);
    if (!uri || !label) return fail(report, { line: lineOf(i), reason: "esco_uri ou label manquant" });
    let id: string;
    try {
      id = escoSkillId(uri);
    } catch (e) {
      return fail(report, { line: lineOf(i), reason: (e as Error).message });
    }
    if (seen.has(id)) return skip(report, { line: lineOf(i), key: id, reason: "doublon dans le fichier" });
    seen.add(id);
    skills.push({
      skill_id: id, label, esco_uri: uri, category_id: null, kind: emptyToNull(r.skill_type),
      source: "esco", tier: "core", description: emptyToNull(r.description), review_status: "validated",
    });
    for (const a of splitList(r.aliases)) {
      if (normalizeKey(a) !== normalizeKey(label)) aliases.push({ skill_id: id, alias: a, lang: "fr" });
    }
  });
  return { skills, aliases };
}

/**
 * Compétences custom (fichier v2, 12 catégories). Si esco_equivalent_label correspond à une
 * compétence ESCO connue, on n'en crée pas de nouvelle : on ajoute les alias à la compétence ESCO.
 */
export function mapCustomSkills(
  rows: Row[],
  escoByLabel: Map<string, string>,
  report: ImportReport,
): { skills: SkillRow[]; aliases: AliasRow[] } {
  const skills: SkillRow[] = [];
  const aliases: AliasRow[] = [];
  const seen = new Set<string>();
  const validCats = new Set<string>(CATEGORY_IDS);
  rows.forEach((r, i) => {
    const label = emptyToNull(r.label);
    if (!label) return fail(report, { line: lineOf(i), reason: "label manquant" });
    const rawAliases = splitList(r.aliases);

    const escoId = escoByLabel.get(normalizeKey(r.esco_equivalent_label));
    if (escoId) {
      for (const a of [label, ...rawAliases]) aliases.push({ skill_id: escoId, alias: a, lang: "fr" });
      return skip(report, { line: lineOf(i), key: escoId, reason: `fusionnée avec ${escoId} (alias ajoutés)` });
    }

    const category = (r.category ?? "").trim();
    if (!validCats.has(category)) {
      return fail(report, { line: lineOf(i), key: label, reason: `catégorie inconnue : ${category || "vide"}` });
    }
    const slug = (r.skill_id ?? "").trim().replace(/^custom:/, "") || slugify(label);
    const id = `custom:${slugify(slug)}`;
    if (seen.has(id)) return skip(report, { line: lineOf(i), key: id, reason: "doublon dans le fichier" });
    seen.add(id);
    skills.push({
      skill_id: id, label, esco_uri: null, category_id: category, kind: emptyToNull(r.kind),
      source: "custom", tier: null, description: null, review_status: "validated",
    });
    for (const a of rawAliases) {
      if (normalizeKey(a) !== normalizeKey(label)) aliases.push({ skill_id: id, alias: a, lang: "fr" });
    }
  });
  return { skills, aliases: dedupeAliases(aliases) };
}

export function dedupeAliases(aliases: AliasRow[]): AliasRow[] {
  const seen = new Set<string>();
  return aliases.filter((a) => {
    const k = `${a.skill_id}|${a.alias}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/* ------------------------- Règles de preuve (seed) ------------------------ */

export type EvidenceRuleRow = { skill_id: string; signal_type: string; pattern: string; strength: number };
const SIGNAL_TYPES = new Set(["language", "dependency", "file", "folder", "readme_keyword"]);

/**
 * Résout l'étiquette de chaque règle vers un skill_id (label ou alias, normalisés).
 * Une étiquette inconnue est signalée dans le rapport, jamais créée silencieusement.
 */
export function mapEvidenceRules(
  rows: Row[],
  skillByName: Map<string, string>,
  report: ImportReport,
): EvidenceRuleRow[] {
  const out: EvidenceRuleRow[] = [];
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const label = (r.skill_label ?? "").trim();
    const signal = (r.signal_type ?? "").trim();
    const pattern = (r.pattern ?? "").trim();
    if (!SIGNAL_TYPES.has(signal) || !pattern) {
      return fail(report, { line: lineOf(i), key: label, reason: "signal_type ou pattern invalide" });
    }
    const skillId = skillByName.get(normalizeKey(label));
    if (!skillId) return fail(report, { line: lineOf(i), key: label, reason: "compétence inconnue (à importer ou créer par l'admin)" });
    const k = `${skillId}|${signal}|${pattern}`;
    if (seen.has(k)) return skip(report, { line: lineOf(i), key: k, reason: "doublon dans le fichier" });
    seen.add(k);
    const strength = Number.parseFloat(r.strength ?? "1");
    out.push({ skill_id: skillId, signal_type: signal, pattern, strength: Number.isFinite(strength) ? strength : 1 });
  });
  return out;
}
