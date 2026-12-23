/**
 * Pré-remplissage étudiant (phase 9) : texte d'un CV (PDF) ou d'une note vocale -> brouillon de profil.
 * Aucune preuve n'est attribuée : tout reste déclaratif jusqu'à l'ajout de liens ou d'attestations.
 */
import { z } from "zod";
import { normalizeKey } from "../import/normalize";
import { buildCertIndex, matchCertification } from "../certifications/match";
import { containsTerm, findCity, findSkills, findTasks, prepareText, type PrefillDictionary } from "./match";

const exp = z.object({
  company_name: z.string().min(1).max(200), position: z.string().max(120).nullable(),
  position_type: z.enum(["stage", "cdd", "cdi", "freelance", "projet_academique", "associatif"]).nullable(),
  start_date: z.string().nullable(), end_date: z.string().nullable(), missions: z.array(z.string()),
}).strict();
const proj = z.object({
  name: z.string().min(1).max(120), description: z.string().max(2000).nullable(),
  source_url: z.string().nullable(), demo_url: z.string().nullable(), skills: z.array(z.string()), tasks: z.array(z.string()),
}).strict();
export const cvDraftSchema = z.object({
  identity: z.object({ full_name: z.string().nullable(), email: z.string().nullable(), phone: z.string().nullable(), city: z.string().nullable(), github_username: z.string().nullable() }).strict(),
  education: z.object({ study_level: z.string().nullable(), field: z.string().nullable(), graduation_year: z.number().int().nullable(), institution_id: z.string().nullable(), institution_name: z.string().nullable() }).strict(),
  experiences: z.array(exp).max(10),
  projects: z.array(proj).max(10),
  skills: z.array(z.object({ skill_id: z.string(), label: z.string() }).strict()).max(60),
  certifications: z.array(z.object({ cert_id: z.string(), name: z.string() }).strict()).max(20),
  /** Certifications citées mais absentes du catalogue : conservées en saisie libre (classées ensuite). */
  other_certifications: z.array(z.string().min(2).max(120)).max(20),
  missing: z.array(z.string()),
}).strict();
export type CvDraft = z.infer<typeof cvDraftSchema>;

type Section = "header" | "experience" | "projects" | "education" | "skills" | "certifications" | "other";
const HEADINGS: [Section, RegExp][] = [
  ["experience", /^(experiences?( professionnelles?)?|parcours professionnel|stages?( et experiences?)?|work experience)$/],
  ["projects", /^(projets?( academiques| personnels| realises| techniques)?|projects?)$/],
  ["education", /^(formations?|education|cursus|etudes|diplomes?)$/],
  ["skills", /^(competences( techniques)?|technologies|outils|skills)$/],
  ["certifications", /^(certifications?|certificats?)$/],
  ["other", /^(langues|loisirs|centres d.interets?|interets|references|profil|a propos|resume)$/],
];
const MONTHS: [RegExp, number][] = [
  [/^janv|^jan/, 1], [/^fev|^feb/, 2], [/^mars|^mar/, 3], [/^avr|^apr/, 4], [/^mai|^may/, 5], [/^juin|^jun/, 6],
  [/^juil|^jul/, 7], [/^aout|^aug/, 8], [/^sept|^sep/, 9], [/^oct/, 10], [/^nov/, 11], [/^dec/, 12],
];
const DATE_RE = /(\d{1,2})[/.-](20\d{2})|([a-z]{3,9})\.?\s+(20\d{2})|\b(20\d{2})\b|(aujourd.hui|present|en cours|actuel(?:lement)?)/g;
const pad = (n: number) => String(n).padStart(2, "0");

function datesIn(line: string): (string | null)[] {
  const out: (string | null)[] = [];
  for (const m of normalizeKey(line).matchAll(DATE_RE)) {
    if (m[6]) out.push(null);
    else if (m[1]) out.push(`${m[2]}-${pad(Math.min(12, Math.max(1, Number(m[1]))))}-01`);
    else if (m[3]) {
      const mo = MONTHS.find(([re]) => re.test(m[3]))?.[1];
      out.push(mo ? `${m[4]}-${pad(mo)}-01` : `${m[4]}-01-01`);
    } else if (m[5]) out.push(`${m[5]}-01-01`);
  }
  return out;
}

function splitSections(lines: string[]): Record<Section, string[]> {
  const out: Record<Section, string[]> = { header: [], experience: [], projects: [], education: [], skills: [], certifications: [], other: [] };
  let cur: Section = "header";
  for (const l of lines) {
    const n = normalizeKey(l).replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
    const h = l.length <= 45 ? HEADINGS.find(([, re]) => re.test(n)) : undefined;
    if (h) cur = h[0];
    else out[cur].push(l);
  }
  return out;
}

const URL_RE = /https?:\/\/[^\s)>\]]+|(?:www\.)?github\.com\/[^\s)>\]]+/gi;
const BULLET = /^[•\-*▪◦·●]\s*/;

function blocks(lines: string[]): string[][] {
  const out: string[][] = [];
  for (const l of lines) {
    if (BULLET.test(l) || !out.length || datesIn(l).length > 0) out.push([l.replace(BULLET, "")]);
    else out[out.length - 1].push(l);
  }
  return out;
}

const positionType = (t: string): CvDraft["experiences"][number]["position_type"] => {
  const n = normalizeKey(t);
  if (/\bpfe\b|projet de fin|academique/.test(n)) return "projet_academique";
  if (/stage|stagiaire|intern/.test(n)) return "stage";
  if (/\bcdi\b/.test(n)) return "cdi";
  if (/\bcdd\b/.test(n)) return "cdd";
  if (/freelance|independant/.test(n)) return "freelance";
  if (/associati|benevol|club/.test(n)) return "associatif";
  return null;
};

export function parseCvText(raw: string, dict: PrefillDictionary, now = new Date()): CvDraft {
  const text = raw.replace(/\r/g, "").slice(0, 50_000);
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const s = splitSections(lines);
  const norm = normalizeKey(text);
  const taskIds = dict.tasks.map((t) => t.id);

  const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(text)?.[0] ?? null;
  const phoneRaw = /(?:\+212|00212|0)[\s.-]*[5-7](?:[\s.-]*\d){8}/.exec(text)?.[0];
  const digits = phoneRaw?.replace(/\D/g, "") ?? "";
  const phone = !phoneRaw ? null : digits.startsWith("00212") ? `+${digits.slice(2)}` : digits.startsWith("212") ? `+${digits}` : `+212${digits.slice(1)}`;
  const full_name = lines.slice(0, 6).find((l) => /^[\p{L}' -]{4,50}$/u.test(l) && l.split(/\s+/).length >= 2 && l.split(/\s+/).length <= 4 && !HEADINGS.some(([, re]) => re.test(normalizeKey(l)))) ?? null;
  const github_username = /github\.com\/([A-Za-z0-9-]{1,39})(?=[/\s)]|$)/i.exec(text)?.[1] ?? null;

  // Formation
  const edu = s.education.length ? s.education.join("\n") : text;
  // « Scrum Master », « Master Data Management »... ne sont pas des diplômes.
  const eduN = normalizeKey(edu).replace(/scrum master|master data|master class|masterclass|mastercard/g, " ");
  const study_level = /cycle (d.)?ingenieur|ingenieur d.etat|ecole d.ingenieurs?|genie /.test(eduN) ? "Cycle ingénieur"
    : /\bmaster\b/.test(eduN) ? "Master" : /\blicence\b|\bbachelor\b/.test(eduN) ? "Licence"
    : /\bbts\b/.test(eduN) ? "BTS" : /\bdut\b/.test(eduN) ? "DUT" : null;
  const field = /(?:filiere|specialite|option|parcours)\s*[:\-–]?\s*([a-z0-9 &'/-]{3,60})/.exec(eduN)?.[1]?.trim() ?? null;
  const maxYear = now.getFullYear() + 4;
  const years = [...eduN.matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1])).filter((y) => y <= maxYear);
  const p = prepareText(edu);
  const inst = dict.institutions
    .map((i) => ({ i, len: containsTerm(p, i.nom) ? i.nom.length + 100 : i.abreviation && i.abreviation.length >= 3 && containsTerm(p, i.abreviation) ? i.abreviation.length : 0 }))
    .filter((x) => x.len > 0).sort((a, b) => b.len - a.len)[0]?.i;

  // Expériences
  const experiences = blocks(s.experience).filter((b) => datesIn(b.join(" ")).length > 0).slice(0, 10).map((b) => {
    const head = b[0];
    const d = datesIn(b.join(" "));
    const label = head.replace(/\(?\b(?:\d{1,2}[/.-])?20\d{2}\b\)?/g, "").replace(/aujourd.hui|présent|en cours|actuel(lement)?/gi, "").replace(/\b(?:janv|févr|fevr|mars|avr|mai|juin|juil|août|aout|sept|oct|nov|déc|dec)[a-zéû]*\.?/gi, "").replace(/\s*[-–—|]\s*$/g, "").trim();
    const parts = label.split(/\s+[-–—|@,]\s+|\s+chez\s+|\s+at\s+/i).map((x) => x.trim()).filter(Boolean);
    return {
      position: (parts[0] ?? null)?.slice(0, 120) ?? null,
      company_name: (parts[1] ?? b[1]?.replace(BULLET, "") ?? "À préciser").slice(0, 200),
      position_type: positionType(b.join(" ")),
      start_date: d[0] ?? null,
      end_date: d.length > 1 ? d[1] : null,
      missions: findTasks(b.join(" "), taskIds),
    };
  });

  // Projets
  const projects = blocks(s.projects).slice(0, 10).map((b) => {
    const all = b.join("\n");
    const urls = [...all.matchAll(URL_RE)].map((m) => (m[0].startsWith("http") ? m[0] : `https://${m[0]}`).replace(/[.,;]+$/, ""));
    const gh = urls.find((u) => /github\.com\/[^/]+\/[^/]+/i.test(u)) ?? null;
    const name = b[0].replace(URL_RE, "").split(/\s*[:–—]\s*|\s+-\s+/)[0].trim().slice(0, 120) || "Projet";
    return {
      name, description: all.replace(URL_RE, "").trim().slice(0, 2000) || null,
      source_url: gh, demo_url: urls.find((u) => u !== gh) ?? null,
      skills: findSkills(all, dict.skills), tasks: findTasks(all, taskIds),
    };
  }).filter((x) => x.name.length > 1);

  // Compétences et certifications reconnues au catalogue
  const label = new Map(dict.skills.map((x) => [x.skill_id, x.label]));
  const skills = findSkills(text, dict.skills).slice(0, 60).map((id) => ({ skill_id: id, label: label.get(id) ?? id }));
  const index = buildCertIndex(dict.certs);
  const certName = new Map(dict.certs.map((c) => [c.cert_id, c.name]));
  const certIds = new Set<string>();
  const otherCerts = new Set<string>();
  // Section « Certifications » : une ligne non reconnue au catalogue est gardée telle quelle (jamais perdue).
  for (const l of s.certifications) {
    const cleaned = l.replace(BULLET, "").replace(/\(?\b20\d{2}\b\)?/g, "").replace(/\s*[-–—|·,]\s*$/g, "").trim();
    const known = [cleaned, ...cleaned.split(/\s*[,;|–—]\s*|\s+-\s+/), ...(cleaned.match(/\b[A-Z]{2,5}-?\d{2,4}\b/g) ?? [])].some((x) => matchCertification(x.trim(), index));
    if (!known && cleaned.length >= 2) otherCerts.add(cleaned.slice(0, 120));
  }
  for (const l of [...s.certifications, ...lines]) {
    for (const piece of [l, ...l.split(/\s*[,;|–—]\s*|\s+-\s+/)]) {
      const id = matchCertification(piece.replace(BULLET, "").replace(/\(?\b20\d{2}\b\)?/g, "").trim(), index);
      if (id) certIds.add(id);
    }
    for (const code of l.match(/\b[A-Z]{2,5}-?\d{2,4}\b/g) ?? []) {
      const id = matchCertification(code, index);
      if (id) certIds.add(id);
    }
  }

  const missing: string[] = [];
  if (!full_name) missing.push("Nom complet");
  if (!email) missing.push("Email");
  if (!phone) missing.push("Téléphone (format +212...)");
  const city = findCity(s.header.join("\n") || text, dict.cities);
  if (!city) missing.push("Ville");
  if (!study_level) missing.push("Niveau d'études");
  if (!inst) missing.push("Établissement (à choisir dans la liste)");
  if (!projects.some((x) => x.source_url || x.demo_url)) {
    missing.push("Lien GitHub public, démo déployée ou attestation pour activer l'indice de preuve de vos projets");
  }
  if (experiences.some((x) => !x.start_date)) missing.push("Dates de début et de fin des expériences");
  if (!/disponib/.test(norm)) missing.push("Disponibilité (date de début possible du PFE)");

  return cvDraftSchema.parse({
    identity: { full_name, email, phone, city, github_username },
    education: { study_level, field, graduation_year: years.length ? Math.max(...years) : null, institution_id: inst?.id ?? null, institution_name: inst?.nom ?? null },
    experiences, projects, skills,
    certifications: [...certIds].slice(0, 20).map((id) => ({ cert_id: id, name: certName.get(id) ?? id })),
    other_certifications: [...otherCerts].slice(0, 20),
    missing,
  });
}
