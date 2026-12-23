/**
 * Actions typées de l'Assistant RH sur le formulaire d'offre : remplir, modifier un champ, ajouter / retirer des
 * outils, ajuster les pondérations, changer d'étape. Elles ne modifient QUE le brouillon du formulaire (navigateur) :
 * le recruteur relit et enregistre lui-même. Analyse déterministe d'abord, Tool Calling en renfort.
 */
import { z } from "zod";
import { CATEGORY_IDS } from "../import/mappers";
import { normalizeKey } from "../import/normalize";
import { CATEGORY_LABELS } from "../certifications/labels";
import { extractionEnabled, OFFER_COMMAND_PROMPT } from "@/config/ai";
import { callTool, type LlmDeps, type ToolSpec } from "../ai/llm";
import { findCity, findSkills, type PrefillDictionary } from "../prefill/match";
import { offerDraftSchema, TITLE_MISSING, type OfferDraft } from "../prefill/offer";
import type { Lang } from "./lang";

const skill = z.object({ skill_id: z.string().min(1), label: z.string().min(1) });
export const OFFER_FIELDS = ["title", "city", "duration_months", "positions", "domain_category_id", "description", "profile_mode"] as const;
export type OfferField = (typeof OFFER_FIELDS)[number];
export const offerActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("fill"), draft: offerDraftSchema }),
  z.object({ type: z.literal("set_field"), field: z.enum(OFFER_FIELDS), value: z.string().max(10_000) }),
  z.object({ type: z.literal("add_tools"), kind: z.enum(["required", "optional"]), tools: z.array(skill).min(1).max(20) }),
  z.object({ type: z.literal("remove_tools"), tools: z.array(skill).min(1).max(20) }),
  z.object({ type: z.literal("set_weights"), weights: z.object({ projects: z.number().int().min(0).max(100), certifications: z.number().int().min(0).max(100), experiences: z.number().int().min(0).max(100) }).refine((w) => w.projects + w.certifications + w.experiences === 100) }),
  z.object({ type: z.literal("goto_step"), step: z.number().int().min(1).max(5) }),
]);
export type OfferFormAction = z.infer<typeof offerActionSchema>;

const NUMBER_WORDS: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12 };
const NUM = `(\\d{1,3}|${Object.keys(NUMBER_WORDS).join("|")})`;
const toInt = (s: string) => (/^\d+$/.test(s) ? Number(s) : NUMBER_WORDS[s] ?? NaN);
const EDIT = /\b(change|changer|modifie|modifier|mets|mettre|met|remplace|remplacer|renomme|fixe|fixer|definis|regle|regler|passe|ajoute|ajouter|rajoute|retire|retirer|enleve|enlever|supprime|supprimer|set|update|add|remove|va|aller|ouvre|go|corrige)\b/;
const ADD = /\b(ajoute|ajouter|rajoute|rajouter|add|inclus|inclure)\b/;
const REMOVE = /\b(retire|retirer|enleve|enlever|supprime|supprimer|remove|sans)\b/;
const OPTIONAL = /\b(souhait\w*|bonus|un plus|optionnel\w*|optional|nice to have|desirable|apprecie\w*)\b/;
const VALUE = String.raw`\s*(?:en|par|a|à|:|=|to|comme)?\s*["«“]?(.+?)["»”]?\s*$`;

/** Commandes en langage naturel (FR / EN) -> actions typées. Liste vide si le message n'est pas une modification. */
export function parseOfferCommand(message: string, dict: PrefillDictionary): OfferFormAction[] {
  const raw = message.trim();
  const n = normalizeKey(raw);
  if (!EDIT.test(n) && !/\b(titre|ville|duree|postes?|domaine|ponderation|etape)\s*[:=]/.test(n)) return [];
  const out: OfferFormAction[] = [];
  const keepCase = (re: RegExp) => { const m = re.exec(raw); return m?.[1]?.trim() ?? null; };

  const title = keepCase(new RegExp(String.raw`(?:le\s+)?(?:titre|intitul[ée]|title)` + VALUE, "i"));
  // « titre en X et la ville à Rabat » : l'intitulé s'arrête à la commande suivante.
  const cleanTitle = title?.split(/\s*(?:,|\bet\b|\band\b)\s+(?:la|le|les|l'|the|ajoute|retire|mets)\b/i)[0].trim();
  if (cleanTitle && !/^(de |du |d')/.test(cleanTitle) && cleanTitle.length >= 3) out.push({ type: "set_field", field: "title", value: cleanTitle.slice(0, 150) });
  const desc = keepCase(new RegExp(String.raw`(?:la\s+)?description` + VALUE, "i"));
  if (desc && desc.length >= 10) out.push({ type: "set_field", field: "description", value: desc });

  if (/\bville\b|\bcity\b|\blieu\b/.test(n)) {
    const city = findCity(raw, dict.cities);
    if (city) out.push({ type: "set_field", field: "city", value: city });
  }
  const dur = new RegExp(`(?:duree|duration)[^\\d]{0,20}${NUM}|${NUM}\\s*mois`).exec(n);
  if (dur && /duree|duration|mois/.test(n) && !/experience/.test(n)) {
    const v = toInt(dur[1] ?? dur[2]);
    if (v >= 1 && v <= 12) out.push({ type: "set_field", field: "duration_months", value: String(v) });
  }
  const pos = new RegExp(`${NUM}\\s*(?:postes?|stagiaires?|places?|positions?)\\b|(?:nombre de postes|postes?)\\s*(?:a|à|:|=|en)?\\s*${NUM}`).exec(n);
  if (pos) {
    const v = toInt(pos[1] ?? pos[2]);
    if (v >= 1 && v <= 100) out.push({ type: "set_field", field: "positions", value: String(v) });
  }
  if (/\bdomaine\b|\bdomain\b/.test(n)) {
    const d = (Object.entries(CATEGORY_LABELS) as [string, string][]).find(([id, label]) => n.includes(normalizeKey(label)) || n.includes(id.replace(/_/g, " ")));
    if (d && (CATEGORY_IDS as readonly string[]).includes(d[0])) out.push({ type: "set_field", field: "domain_category_id", value: d[0] });
  }
  if (/\b(strategie|profil|mode|strategy)\b/.test(n)) {
    const mode = /polyvalent|equilibre|balanced/.test(n) ? "balanced" : /specialiste|specialist|pointu/.test(n) ? "specialist" : /standard/.test(n) ? "standard" : null;
    if (mode) out.push({ type: "set_field", field: "profile_mode", value: mode });
  }

  // Outils (dictionnaire uniquement) : ajout indispensable / souhaitable, ou retrait.
  const label = new Map(dict.skills.map((s) => [s.skill_id, s.label]));
  const tools = findSkills(raw, dict.skills).map((id) => ({ skill_id: id, label: label.get(id) ?? id }));
  if (tools.length && REMOVE.test(n)) out.push({ type: "remove_tools", tools });
  else if (tools.length && ADD.test(n)) out.push({ type: "add_tools", kind: OPTIONAL.test(n) ? "optional" : "required", tools });

  if (/ponderation|poids|weights?|repartition/.test(n)) {
    const pick = (re: RegExp) => { const m = re.exec(n); return m ? Number(m[1]) : null; };
    const p = pick(/projets?\s*[:=]?\s*(\d{1,3})|(\d{1,3})\s*%?\s*(?:pour les |en )?projets?/);
    const c = pick(/certifications?\s*[:=]?\s*(\d{1,3})/);
    const e = pick(/experiences?\s*[:=]?\s*(\d{1,3})/);
    const nums = [...n.matchAll(/\b(\d{1,3})\b/g)].map((m) => Number(m[1]));
    const w = p !== null && c !== null && e !== null ? [p, c, e] : nums.length === 3 ? nums : null;
    if (w && w.reduce((a, b) => a + b, 0) === 100) out.push({ type: "set_weights", weights: { projects: w[0], certifications: w[1], experiences: w[2] } });
  }
  const step = /\betape\s*(\d)\b|\bstep\s*(\d)\b/.exec(n);
  if (step && /\b(va|aller|passe|ouvre|go|affiche|retour|revenir)\b/.test(n)) out.push({ type: "goto_step", step: Number(step[1] ?? step[2]) });
  return out.filter((a) => offerActionSchema.safeParse(a).success);
}

/* ------------------------------ Tool Calling (renfort) ------------------------------ */

const llmCommandSchema = z.object({
  title: z.string().optional(), city: z.string().optional(), duration_months: z.coerce.number().optional(), positions: z.coerce.number().optional(),
  domain_category_id: z.string().optional(), description: z.string().optional(), profile_mode: z.string().optional(),
  add_required: z.array(z.string()).optional(), add_optional: z.array(z.string()).optional(), remove: z.array(z.string()).optional(),
  weights: z.object({ projects: z.coerce.number(), certifications: z.coerce.number(), experiences: z.coerce.number() }).optional(),
  goto_step: z.coerce.number().optional(),
}).passthrough();
const strs = { type: "array" as const, items: { type: "string" as const } };
const EDIT_TOOL: ToolSpec<z.infer<typeof llmCommandSchema>> = {
  name: "edit_offer_form",
  description: "Modifie le brouillon du formulaire d'offre (relu ensuite par le recruteur).",
  schema: llmCommandSchema,
  parameters: {
    type: "object",
    properties: {
      title: { type: "string" }, city: { type: "string" }, duration_months: { type: "integer" }, positions: { type: "integer" },
      domain_category_id: { type: "string", enum: [...CATEGORY_IDS] }, description: { type: "string" },
      profile_mode: { type: "string", enum: ["standard", "balanced", "specialist"] },
      add_required: strs, add_optional: strs, remove: strs,
      weights: { type: "object", properties: { projects: { type: "number" }, certifications: { type: "number" }, experiences: { type: "number" } } },
      goto_step: { type: "integer" },
    },
  },
};

/** Arguments du LLM -> actions typées, revalidées (outils du dictionnaire, ville connue, bornes). */
export function actionsFromLlm(a: z.infer<typeof llmCommandSchema>, dict: PrefillDictionary): OfferFormAction[] {
  const label = new Map(dict.skills.map((s) => [s.skill_id, s.label]));
  const tools = (xs?: string[]) => [...new Set((xs ?? []).flatMap((x) => findSkills(x, dict.skills)))].map((id) => ({ skill_id: id, label: label.get(id) ?? id }));
  const out: OfferFormAction[] = [];
  if (a.title?.trim()) out.push({ type: "set_field", field: "title", value: a.title.trim().slice(0, 150) });
  const city = a.city ? findCity(a.city, dict.cities) : null;
  if (city) out.push({ type: "set_field", field: "city", value: city });
  if (a.duration_months && a.duration_months >= 1 && a.duration_months <= 12) out.push({ type: "set_field", field: "duration_months", value: String(Math.round(a.duration_months)) });
  if (a.positions && a.positions >= 1 && a.positions <= 100) out.push({ type: "set_field", field: "positions", value: String(Math.round(a.positions)) });
  if (a.domain_category_id && (CATEGORY_IDS as readonly string[]).includes(a.domain_category_id)) out.push({ type: "set_field", field: "domain_category_id", value: a.domain_category_id });
  if (a.description?.trim()) out.push({ type: "set_field", field: "description", value: a.description.trim() });
  if (a.profile_mode && ["standard", "balanced", "specialist"].includes(a.profile_mode)) out.push({ type: "set_field", field: "profile_mode", value: a.profile_mode });
  const req = tools(a.add_required), opt = tools(a.add_optional), rem = tools(a.remove);
  if (req.length) out.push({ type: "add_tools", kind: "required", tools: req });
  if (opt.length) out.push({ type: "add_tools", kind: "optional", tools: opt });
  if (rem.length) out.push({ type: "remove_tools", tools: rem });
  if (a.weights) out.push({ type: "set_weights", weights: { projects: Math.round(a.weights.projects), certifications: Math.round(a.weights.certifications), experiences: Math.round(a.weights.experiences) } });
  if (a.goto_step) out.push({ type: "goto_step", step: Math.round(a.goto_step) });
  return out.filter((x) => offerActionSchema.safeParse(x).success);
}

/** Commande -> actions : règles d'abord ; LLM seulement si la phrase est une modification non comprise. */
export async function interpretOfferCommand(message: string, dict: PrefillDictionary, deps: LlmDeps = {}): Promise<OfferFormAction[]> {
  const local = parseOfferCommand(message, dict);
  if (local.length || !EDIT.test(normalizeKey(message)) || !extractionEnabled(deps.env ?? process.env)) return local;
  const r = await callTool(EDIT_TOOL, OFFER_COMMAND_PROMPT, message.slice(0, 2000), deps).catch(() => null);
  return r ? actionsFromLlm(r.args, dict) : [];
}

/* ------------------------------ Conseil ------------------------------ */

/** Champs manquants et pistes d'amélioration d'un brouillon d'offre. */
export function adviseOffer(d: OfferDraft | null, lang: Lang): { missing: string[]; tips: string[] } {
  const en = lang === "en";
  if (!d) return { missing: [], tips: [] };
  const missing: string[] = [];
  if (!d.title || d.warnings.includes(TITLE_MISSING)) missing.push(en ? "Job title" : "Intitulé du poste");
  if (!d.city) missing.push(en ? "City" : "Ville");
  if (!d.duration_months) missing.push(en ? "Duration (months)" : "Durée (mois)");
  if (!d.domain_category_id) missing.push(en ? "Main domain" : "Domaine principal");
  if (!d.required_tools.length) missing.push(en ? "Required tools" : "Outils indispensables");
  const tips: string[] = [];
  if (d.required_tools.length > 8) tips.push(en ? `${d.required_tools.length} required tools: move some to nice-to-have, or few candidates will match.` : `${d.required_tools.length} outils indispensables : passez-en certains en souhaitables, sinon peu de candidats correspondront.`);
  if (d.required_tools.length && !d.desired_tools.length) tips.push(en ? "Add 1 to 3 nice-to-have tools to rank close profiles better." : "Ajoutez 1 à 3 outils souhaitables pour mieux départager des profils proches.");
  if ((d.description ?? "").length < 120) tips.push(en ? "Describe the missions in a few sentences: it helps candidates and the matching." : "Décrivez les missions en quelques phrases : cela aide les candidats et le classement.");
  if (d.weights.certifications > 0 && !d.cert_categories.length) tips.push(en ? "Certifications have weight but no category: pick at least one at step 2." : "Les certifications ont un poids mais aucune catégorie : choisissez-en au moins une à l'étape 2.");
  if (d.weights.projects < 40) tips.push(en ? "Projects weigh less than 40%: proven projects are the most reliable signal for a PFE." : "Les projets pèsent moins de 40 % : les projets prouvés sont le signal le plus fiable pour un PFE.");
  return { missing, tips };
}

/** Résumé lisible d'une action (réponse de l'assistant). */
export function describeAction(a: OfferFormAction, lang: Lang): string {
  const en = lang === "en";
  const F: Record<OfferField, string> = en
    ? { title: "Title", city: "City", duration_months: "Duration (months)", positions: "Positions", domain_category_id: "Domain", description: "Description", profile_mode: "Profile strategy" }
    : { title: "Intitulé", city: "Ville", duration_months: "Durée (mois)", positions: "Postes", domain_category_id: "Domaine", description: "Description", profile_mode: "Stratégie de profil" };
  switch (a.type) {
    case "fill": return en ? "Form filled from your description" : "Formulaire rempli depuis votre description";
    case "set_field": return `${F[a.field]} → ${a.field === "domain_category_id" ? CATEGORY_LABELS[a.value] ?? a.value : a.field === "description" ? `${a.value.slice(0, 60)}…` : a.value}`;
    case "add_tools": return `${a.kind === "required" ? (en ? "Required tools" : "Outils indispensables") : (en ? "Nice-to-have tools" : "Outils souhaitables")} + ${a.tools.map((t) => t.label).join(", ")}`;
    case "remove_tools": return `${en ? "Removed" : "Retiré"} : ${a.tools.map((t) => t.label).join(", ")}`;
    case "set_weights": return `${en ? "Weights" : "Pondérations"} : ${a.weights.projects} / ${a.weights.certifications} / ${a.weights.experiences}`;
    case "goto_step": return `${en ? "Step" : "Étape"} ${a.step}`;
  }
}

/** Applique des actions à un brouillon (pur) : même logique que le formulaire côté navigateur. */
export function applyActionsToDraft(base: OfferDraft | null, actions: OfferFormAction[]): OfferDraft | null {
  let d = base ? structuredClone(base) : null;
  for (const a of actions) {
    if (a.type === "fill") { d = structuredClone(a.draft); continue; }
    if (!d) continue;
    if (a.type === "set_field") {
      if (a.field === "duration_months" || a.field === "positions") d[a.field] = Number(a.value);
      else if (a.field === "profile_mode") d.profile_mode = a.value as OfferDraft["profile_mode"];
      else if (a.field === "domain_category_id") d.domain_category_id = a.value as OfferDraft["domain_category_id"];
      else d[a.field] = a.value;
      if (a.field === "title") d.warnings = d.warnings.filter((w) => w !== TITLE_MISSING);
    }
    if (a.type === "add_tools") {
      const ids = new Set(a.tools.map((t) => t.skill_id));
      d.required_tools = d.required_tools.filter((t) => !ids.has(t.skill_id));
      d.desired_tools = d.desired_tools.filter((t) => !ids.has(t.skill_id));
      if (a.kind === "required") d.required_tools.push(...a.tools); else d.desired_tools.push(...a.tools);
    }
    if (a.type === "remove_tools") {
      const ids = new Set(a.tools.map((t) => t.skill_id));
      d.required_tools = d.required_tools.filter((t) => !ids.has(t.skill_id));
      d.desired_tools = d.desired_tools.filter((t) => !ids.has(t.skill_id));
    }
    if (a.type === "set_weights") d.weights = a.weights;
  }
  return d;
}
