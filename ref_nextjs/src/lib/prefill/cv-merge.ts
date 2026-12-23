/**
 * Import de CV incrémental (pur, testé) : chaque analyse (PDF, texte, dictée, « j'ai aussi une certif... »)
 * s'AJOUTE au brouillon existant au lieu de l'écraser. Les éléments partiels sont signalés par champ
 * (indicateur discret « incomplet » sous la case), sans jamais bloquer l'enregistrement.
 */
import { normalizeKey } from "../import/normalize";
import type { CvDraft } from "./cv";
import type { ProfileFill } from "./chat";

type Exp = CvDraft["experiences"][number];
type Proj = CvDraft["projects"][number];
const key = (s: string | null | undefined) => normalizeKey(s ?? "").replace(/[^a-z0-9]+/g, " ").trim();
const uniq = <T>(xs: T[], k: (x: T) => string) => [...new Map(xs.map((x) => [k(x), x] as const)).values()];
const pick = <T>(a: T | null, b: T | null) => (a ?? b);

function mergeProjects(a: Proj[], b: Proj[]): Proj[] {
  const out = a.map((p) => ({ ...p }));
  for (const p of b) {
    const same = out.find((x) => key(x.name) === key(p.name) || (p.source_url && x.source_url === p.source_url));
    if (!same) { out.push({ ...p }); continue; }
    same.description ??= p.description;
    same.source_url ??= p.source_url;
    same.demo_url ??= p.demo_url;
    same.skills = [...new Set([...same.skills, ...p.skills])];
    same.tasks = [...new Set([...same.tasks, ...p.tasks])];
  }
  return out.slice(0, 10);
}
function mergeExperiences(a: Exp[], b: Exp[]): Exp[] {
  const out = a.map((e) => ({ ...e }));
  for (const e of b) {
    const same = out.find((x) => key(x.company_name) === key(e.company_name) && (!x.position || !e.position || key(x.position) === key(e.position)));
    if (!same) { out.push({ ...e }); continue; }
    same.position ??= e.position;
    same.position_type ??= e.position_type;
    same.start_date ??= e.start_date;
    same.end_date ??= e.end_date;
    same.missions = [...new Set([...same.missions, ...e.missions])];
  }
  return out.slice(0, 10);
}

/** Fusion : les valeurs déjà trouvées sont conservées, le complément ne fait qu'ajouter ou combler. */
export function mergeCvDrafts(prev: CvDraft | null, next: CvDraft): CvDraft {
  if (!prev) return next;
  const certs = uniq([...prev.certifications, ...next.certifications], (c) => c.cert_id);
  const known = new Set(certs.map((c) => key(c.name)));
  return {
    identity: Object.fromEntries(Object.entries(prev.identity).map(([k, v]) => [k, pick(v, next.identity[k as keyof CvDraft["identity"]])])) as CvDraft["identity"],
    education: Object.fromEntries(Object.entries(prev.education).map(([k, v]) => [k, pick(v, next.education[k as keyof CvDraft["education"]])])) as CvDraft["education"],
    experiences: mergeExperiences(prev.experiences, next.experiences),
    projects: mergeProjects(prev.projects, next.projects),
    skills: uniq([...prev.skills, ...next.skills], (s) => s.skill_id).slice(0, 60),
    certifications: certs.slice(0, 20),
    other_certifications: uniq([...(prev.other_certifications ?? []), ...(next.other_certifications ?? [])], key).filter((n) => !known.has(key(n))).slice(0, 20),
    missing: next.missing,
  };
}

/** Message de conversation (« j'ai aussi... ») converti en brouillon de CV, pour être fusionné. */
export function cvDraftFromFill(f: ProfileFill): CvDraft {
  return {
    identity: { full_name: null, email: null, phone: null, city: null, github_username: null },
    education: { study_level: null, field: null, graduation_year: null, institution_id: null, institution_name: null },
    experiences: [],
    projects: f.projects.map((p) => ({ name: p.name, description: p.description, source_url: p.source_url, demo_url: p.demo_url, skills: p.skills, tasks: p.tasks })),
    skills: f.skills,
    certifications: f.certifications,
    other_certifications: f.otherCertifications,
    missing: [],
  };
}

/* ------------------------------ Champs incomplets (noms des champs des formulaires) ------------------------------ */

/** Étape 1 (formulaire « Mes informations », brouillon profile:step1). */
export function identityGaps(d: CvDraft): string[] {
  const g: string[] = [];
  if (!d.identity.full_name) g.push("full_name");
  if (!d.identity.email) g.push("email");
  if (!d.identity.phone) g.push("phone");
  if (!d.identity.city) g.push("city");
  if (!d.education.study_level) g.push("study_level");
  if (!d.education.institution_id) g.push("institution_id");
  if (!d.education.graduation_year) g.push("graduation_year");
  return g;
}
/** Projet : lien de preuve, outils, description, nom générique. */
export function projectGaps(p: Proj): string[] {
  const g: string[] = [];
  if (/^(projet|mon projet|project|my project)$/i.test(p.name.trim())) g.push("name");
  if (!p.description) g.push("description");
  if (!p.source_url && !p.demo_url) g.push("source_url");
  if (!p.skills.length) g.push("declared_skills");
  return g;
}
/** Expérience : dates, poste, type, entreprise non précisée, missions. */
export function experienceGaps(e: Exp): string[] {
  const g: string[] = [];
  if (!e.company_name || e.company_name === "À préciser") g.push("company_name");
  if (!e.position) g.push("position");
  if (!e.position_type) g.push("position_type");
  if (!e.start_date) g.push("start_date");
  if (!e.missions.length) g.push("missions");
  return g;
}
/** Certification : jamais d'organisme, de date ni d'identifiant de badge dans un texte libre ; organisme si hors catalogue. */
export function certificationGaps(inCatalog: boolean): string[] {
  return [...(inCatalog ? [] : ["raw_issuer"]), "obtained_at", "verification_url"];
}
/** Libellés courts pour l'infobulle du résumé. */
export const GAP_LABELS: Record<string, string> = {
  full_name: "nom", email: "email", phone: "téléphone", city: "ville", study_level: "niveau d'études", institution_id: "établissement",
  graduation_year: "année de diplôme", name: "nom", description: "description", source_url: "lien GitHub ou démo", declared_skills: "outils",
  company_name: "entreprise", position: "poste", position_type: "type de poste", start_date: "dates", missions: "missions",
  raw_issuer: "organisme", obtained_at: "date d'obtention", verification_url: "identifiant ou lien du badge",
};
export const gapText = (g: string[]) => g.map((x) => GAP_LABELS[x] ?? x).join(", ");
