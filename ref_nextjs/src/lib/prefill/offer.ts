/**
 * Remplissage intelligent RH : fiche de poste collée ou dictée -> brouillon d'offre.
 * Extraction déterministe (règles de src/config/ai.ts + dictionnaires), sortie validée par un schéma zod strict.
 * Sert seule (sans LLM) ou de filet de sécurité à l'extraction par Tool Calling (offer-ai.ts).
 * Rien n'est enregistré : le RH relit et modifie avant chaque étape.
 */
import { z } from "zod";
import { CATEGORY_IDS } from "../import/mappers";
import { normalizeKey } from "../import/normalize";
import { DOMAIN_SIGNALS, GENERIC_TOOLS, isValidJobTitle } from "@/config/ai";
import { findCity, findSkills, findTasks, type PrefillDictionary } from "./match";

const tool = z.object({ skill_id: z.string().min(1), label: z.string().min(1) }).strict();
export const offerDraftSchema = z.object({
  title: z.string().min(3).max(150).nullable(),
  description: z.string().max(10_000).nullable(),
  city: z.string().max(80).nullable(),
  duration_months: z.number().int().min(1).max(12).nullable(),
  positions: z.number().int().min(1).max(100).nullable(),
  /** Années d'expérience demandées (information, distincte de la durée du stage). */
  experience_years: z.number().int().min(0).max(30).nullable().default(null),
  domain_category_id: z.enum(CATEGORY_IDS).nullable(),
  profile_mode: z.enum(["standard", "balanced", "specialist"]),
  required_tools: z.array(tool).max(20),
  desired_tools: z.array(tool).max(20),
  tasks: z.array(z.string()).max(12),
  cert_categories: z.array(z.enum(CATEGORY_IDS)).max(3),
  weights: z.object({ projects: z.number().min(0).max(100), certifications: z.number().min(0).max(100), experiences: z.number().min(0).max(100) }).strict()
    .refine((w) => w.projects + w.certifications + w.experiences === 100, "La somme doit faire 100"),
  /** Points à vérifier (ex. titre non identifié) : affichés au RH, jamais bloquants. */
  warnings: z.array(z.string()).max(10).default([]),
}).strict();
export type OfferDraft = z.infer<typeof offerDraftSchema>;
type Domain = (typeof CATEGORY_IDS)[number];

export const DESIRED = /souhait|apprecie|un plus|atout|bonus|nice to have|idealement|optionnel|serait ideal/;
export const TITLE_MISSING = "Intitulé du poste non identifié : à saisir.";

/** Nombres dictés en toutes lettres (« six mois », « deux postes »). */
const NUMBER_WORDS: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12 };
const NUM = `(\\d{1,2}|${Object.keys(NUMBER_WORDS).join("|")})`;
const toInt = (s: string) => (/^\d+$/.test(s) ? Number(s) : NUMBER_WORDS[s] ?? 0);

/** Libellé de bonus en tête de proposition (« Un plus : Docker, Airflow ») : vaut pour toute la suite de la phrase. */
const DESIRED_LABEL = /^(?:et\s+)?(?:un plus|bonus|atouts?|souhait\w*|apprecie\w*|nice to have|idealement|optionnel\w*)\b[^:]{0,20}:/;
/**
 * Outils par proposition : « Python et SQL requis, Docker serait un plus » => Python, SQL indispensables ; Docker souhaitable.
 * Phrases coupées sur . ! ? ; puis propositions sur les virgules.
 */
export function splitToolText(lines: string[]): { required: string; desired: string } {
  const required: string[] = [];
  const desired: string[] = [];
  for (const sentence of lines.flatMap((l) => l.split(/(?<=[.!?])\s+|\s*;\s*/))) {
    let bonus = false;
    for (const clause of sentence.split(/\s*,\s*/)) {
      const n = normalizeKey(clause);
      if (DESIRED_LABEL.test(n)) bonus = true;
      (bonus || DESIRED.test(n) ? desired : required).push(clause);
    }
  }
  return { required: required.join("\n"), desired: desired.join("\n") };
}

/** Durée, postes, expérience : chaque nombre n'est attribué qu'à son propre sens. */
export function extractNumbers(text: string) {
  const n = normalizeKey(text).replace(/bac\s*\+\s*\d/g, " ").replace(/\b(19|20)\d{2}\b/g, " ");
  const exp = new RegExp(`\\b${NUM}\\s*(?:\\+\\s*)?(ans?|annees?|mois)\\s+(?:d.|minimum d.|au moins d.)?(?:experience|anciennete)`).exec(n)
    ?? new RegExp(`experience\\s*(?:de|:|minimum|d.au moins)?\\s*${NUM}\\s*(ans?|annees?)`).exec(n);
  const masked = exp ? n.replace(exp[0], " ") : n;
  const months = new RegExp(`(?:duree|stage|pfe|periode)?[^.\\n]{0,25}?\\b${NUM}\\s*mois\\b`).exec(masked);
  const positions = new RegExp(`\\b${NUM}\\s*(?:postes?|stagiaires?|places?|profils?|candidats? retenus?|recrues?)\\b`).exec(masked)
    ?? new RegExp(`nombre de (?:postes?|stagiaires?|places?)\\s*[:=]?\\s*${NUM}`).exec(masked);
  const years = exp ? (/mois/.test(exp[2] ?? "") ? 0 : toInt(exp[1])) : null;
  const m = months ? toInt(months[1]) : 0;
  const p = positions ? toInt(positions[1]) : 0;
  return {
    duration_months: m ? Math.min(12, Math.max(1, m)) : null,
    positions: p ? Math.min(100, Math.max(1, p)) : null,
    experience_years: years ?? null,
  };
}

/** Intitulé : ligne « Intitulé : ... », intitulé dans une phrase dictée, ou première ligne courte qui est un vrai titre. */
const PROSE_TITLE = /(?:poste|stage|pfe|offre|profil|recrut\w*|cherch\w*)\s+(?:(?:de|d'|en|un|une|:|pfe|stagiaire)\s+)*([a-z0-9][a-z0-9 &+#./()'-]{2,60}?)(?=\s+(?:a|au|pour|sur|avec|dans|chez|qui|base|basee|pendant|durant|de \d|d'une|d'un|en (?:pfe|stage|alternance)|(?:en )?(?:cdi|cdd))\b|[,.;!?]|$)/;
function proseTitle(line: string): string | null {
  const l = line.replace(/\s+/g, " ").trim();
  const n = normalizeKey(l);
  const m = PROSE_TITLE.exec(n);
  if (!m) return null;
  const at = m.index + m[0].lastIndexOf(m[1]);
  // Accents retirés caractère par caractère : mêmes positions => intitulé repris du texte original.
  const raw = (n.length === l.length ? l.slice(at, at + m[1].length) : m[1]).trim();
  return raw.length >= 3 ? raw.charAt(0).toUpperCase() + raw.slice(1) : null;
}
export function extractTitle(lines: string[]): string | null {
  const labelled = lines.map((l) => /^(?:intitul[ée]|poste|titre|offre|job title)\s*[:\-–]\s*(.+)$/i.exec(l)?.[1]?.trim()).find(Boolean);
  const candidates = [
    labelled,
    ...lines.slice(0, 3).map(proseTitle),
    ...lines.slice(0, 8).filter((l) => l.length <= 90).map((l) => l.replace(/^[#*•\-\s]+|[:\s]+$/g, "")),
    // Tête de la première ligne (« Ingénieur Data & IA à Casablanca, stage de 6 mois »).
    lines[0]?.split(/\s+(?:à|a|au|pour|chez)\s+|\s*[,.;:(]\s*|\s+[–-]\s+/)[0]?.trim(),
  ];
  return candidates.find((c) => isValidJobTitle(c))?.slice(0, 150) ?? null;
}

/** Domaine : le métier (titre, x3) prime sur la stack ; les outils génériques (Docker, Git...) ne classent pas. */
export function pickDomain(title: string | null, text: string, requiredText: string): Domain | null {
  const scoreOf = (s: string, w: number, c: Domain) => (normalizeKey(s).replace(GENERIC_TOOLS, " ").match(DOMAIN_SIGNALS[c])?.length ?? 0) * w;
  const ranked = (CATEGORY_IDS as readonly Domain[])
    .map((c) => ({ c, n: scoreOf(title ?? "", 3, c) + scoreOf(requiredText, 1, c) + scoreOf(text, 0.25, c) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || CATEGORY_IDS.indexOf(a.c) - CATEGORY_IDS.indexOf(b.c));
  return ranked[0]?.c ?? null;
}

export function parseOfferText(raw: string, dict: PrefillDictionary): OfferDraft {
  const text = raw.replace(/\r/g, "").slice(0, 20_000);
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const norm = normalizeKey(text);
  const title = extractTitle(lines);

  // Outils : segments « bonus » => souhaitables ; sinon indispensables. Indispensable l'emporte.
  const label = new Map(dict.skills.map((s) => [s.skill_id, s.label]));
  const { required: requiredText, desired: desiredText } = splitToolText(lines);
  const required = findSkills(requiredText, dict.skills);
  const desired = findSkills(desiredText, dict.skills).filter((s) => !required.includes(s));
  const toTool = (id: string) => ({ skill_id: id, label: label.get(id) ?? id });

  const domain = pickDomain(title, text, requiredText);
  const profile_mode = /polyvalent|equilibre|generaliste|touche-a-tout/.test(norm) ? "balanced"
    : /specialiste|expert|pointu|excellence|tres forte maitrise/.test(norm) ? "specialist" : "standard";
  const certMentioned = /certifi/.test(norm);
  const draft: OfferDraft = {
    title,
    description: text.trim().slice(0, 10_000) || null,
    city: findCity(text, dict.cities),
    ...extractNumbers(text),
    domain_category_id: domain,
    profile_mode,
    required_tools: required.slice(0, 20).map(toTool),
    desired_tools: desired.slice(0, 20).map(toTool),
    tasks: findTasks(text, dict.tasks.map((t) => t.id)).slice(0, 12),
    cert_categories: certMentioned && domain ? [domain] : [],
    weights: certMentioned ? { projects: 45, certifications: 35, experiences: 20 } : { projects: 65, certifications: 0, experiences: 35 },
    warnings: title ? [] : [TITLE_MISSING],
  };
  return offerDraftSchema.parse(draft);
}

/** Message de chat qui ressemble à une description d'offre (pour la proposer au remplissage automatique). */
export function looksLikeOfferDescription(text: string): boolean {
  const n = normalizeKey(text);
  if (n.length < 80) return false;
  const cues = [/\b(poste|offre|stage|pfe|stagiaire|recrut|cherch)/, /\b(mois|duree|ville|casablanca|rabat|competences?|missions?|profil|outils?|requis|souhait)/];
  return cues.every((c) => c.test(n));
}
