/**
 * Extraction d'offre par Tool Calling (Groq / Gemini avec repli), puis contrôle strict :
 * chaque valeur du LLM est revalidée par les règles de src/config/ai.ts et rapprochée des référentiels
 * (outils du dictionnaire, villes, domaines). Une valeur douteuse est écartée au profit de l'extraction
 * déterministe ; sans LLM disponible, l'extraction déterministe seule est renvoyée.
 */
import { z } from "zod";
import { CATEGORY_IDS } from "../import/mappers";
import { normalizeKey } from "../import/normalize";
import { extractionEnabled, isValidJobTitle, OFFER_EXTRACTION_PROMPT, type ProviderId } from "@/config/ai";
import { callTool, type LlmDeps, type ToolSpec } from "../ai/llm";
import { findCity, findSkills, type PrefillDictionary } from "./match";
import { offerDraftSchema, parseOfferText, TITLE_MISSING, type OfferDraft } from "./offer";

const str = z.string().trim().max(200).optional().catch(undefined);
const int = z.coerce.number().int().optional().catch(undefined);
const names = z.array(z.string().trim().min(1).max(80)).max(25).optional().catch(undefined);
export const llmOfferSchema = z.object({
  title: str, city: str, durationMonths: int, positionsCount: int, experienceYears: int,
  domain: z.string().trim().optional().catch(undefined), requiredTools: names, optionalTools: names,
  profileMode: z.enum(["standard", "balanced", "specialist"]).optional().catch(undefined),
  weights: z.object({ projects: z.coerce.number(), certifications: z.coerce.number(), experiences: z.coerce.number() }).optional().catch(undefined),
}).passthrough();
export type LlmOffer = z.infer<typeof llmOfferSchema>;

const list = (description: string) => ({ type: "array" as const, description, items: { type: "string" as const } });
export const FILL_OFFER_TOOL: ToolSpec<LlmOffer> = {
  name: "fill_offer_form",
  description: "Remplit les champs du formulaire d'offre PFE à partir du texte du recruteur.",
  schema: llmOfferSchema,
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "Intitulé de poste concis, ou vide si absent." },
      city: { type: "string" },
      durationMonths: { type: "integer", description: "Durée du stage en mois." },
      positionsCount: { type: "integer", description: "Nombre de postes / stagiaires recherchés." },
      experienceYears: { type: "integer", description: "Années d'expérience demandées." },
      domain: { type: "string", enum: [...CATEGORY_IDS] },
      requiredTools: list("Outils indispensables."),
      optionalTools: list("Outils souhaitables (bonus)."),
      profileMode: { type: "string", enum: ["standard", "balanced", "specialist"] },
      weights: { type: "object", properties: { projects: { type: "number" }, certifications: { type: "number" }, experiences: { type: "number" } } },
    },
  },
};

/** Nom d'outil -> identifiant du dictionnaire (libellé ou alias exact, sinon recherche dans le nom). */
function toSkill(name: string, dict: PrefillDictionary): string | null {
  const n = normalizeKey(name);
  const exact = dict.skills.find((s) => [s.label, ...s.aliases].some((x) => normalizeKey(x) === n));
  return exact?.skill_id ?? findSkills(name, dict.skills)[0] ?? null;
}
const inRange = (v: number | undefined, min: number, max: number) => (v !== undefined && Number.isFinite(v) && v >= min && v <= max ? v : null);

/** Combine LLM et extraction déterministe : le LLM n'apporte que des valeurs revalidées, rien d'inventé. */
export function mergeLlmOffer(base: OfferDraft, llm: LlmOffer, text: string, dict: PrefillDictionary): OfferDraft {
  const norm = normalizeKey(text);
  const label = new Map(dict.skills.map((s) => [s.skill_id, s.label]));
  const tool = (id: string) => ({ skill_id: id, label: label.get(id) ?? id });
  const mapped = (xs: string[] | undefined) => [...new Set((xs ?? []).map((x) => toSkill(x, dict)).filter((x): x is string => Boolean(x)))];

  // Titre : seulement un vrai intitulé, présent dans le texte (mots significatifs retrouvés).
  const words = (llm.title ?? "").split(/[\s/&()-]+/).filter((w) => w.length >= 3);
  const titleOk = isValidJobTitle(llm.title) && words.length > 0 && words.filter((w) => norm.includes(normalizeKey(w))).length >= Math.ceil(words.length / 2);
  const title = titleOk ? llm.title!.slice(0, 150) : base.title;

  // Nombres : acceptés seulement s'ils figurent dans le texte (chiffres ou lettres), dans les bornes.
  const WORDS = ["zero", "(?:un|une)", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze"];
  const present = (v: number | null) => v !== null && (new RegExp(`\\b${v}\\b`).test(norm) || (v <= 12 && new RegExp(`\\b${WORDS[v]}\\b`).test(norm)));
  const pickNum = (v: number | null, fallback: number | null) => (present(v) ? v : fallback);

  // Outils : rapprochés du dictionnaire ; ceux que le LLM n'a pas cités gardent leur classement déterministe.
  const req = mapped(llm.requiredTools);
  const opt = mapped(llm.optionalTools).filter((x) => !req.includes(x));
  const cited = new Set([...req, ...opt]);
  const required = [...req, ...base.required_tools.map((t) => t.skill_id).filter((x) => !cited.has(x))];
  const desired = [...opt, ...base.desired_tools.map((t) => t.skill_id).filter((x) => !cited.has(x) && !required.includes(x))];

  const domain = (CATEGORY_IDS as readonly string[]).includes(llm.domain ?? "") ? (llm.domain as OfferDraft["domain_category_id"]) : base.domain_category_id;
  const city = llm.city ? findCity(llm.city, dict.cities) ?? base.city : base.city;
  const w = llm.weights;
  const weights = w && [w.projects, w.certifications, w.experiences].every((x) => Number.isInteger(x) && x >= 0) && w.projects + w.certifications + w.experiences === 100
    ? { projects: w.projects, certifications: w.certifications, experiences: w.experiences } : base.weights;

  return offerDraftSchema.parse({
    ...base,
    title,
    city,
    duration_months: pickNum(inRange(llm.durationMonths, 1, 12), base.duration_months),
    positions: pickNum(inRange(llm.positionsCount, 1, 100), base.positions),
    experience_years: pickNum(inRange(llm.experienceYears, 0, 30), base.experience_years),
    domain_category_id: domain,
    profile_mode: llm.profileMode ?? base.profile_mode,
    required_tools: required.slice(0, 20).map(tool),
    desired_tools: desired.slice(0, 20).map(tool),
    weights,
    warnings: title ? base.warnings.filter((x) => x !== TITLE_MISSING) : [...new Set([...base.warnings, TITLE_MISSING])],
  });
}

export type OfferExtraction = { draft: OfferDraft; provider: ProviderId | "local" };

/** Extraction complète : LLM (si configuré) contrôlé, sinon déterministe. Ne lève jamais d'erreur LLM. */
export async function extractOfferDraft(text: string, dict: PrefillDictionary, deps: LlmDeps = {}): Promise<OfferExtraction> {
  const base = parseOfferText(text, dict);
  if (!extractionEnabled(deps.env ?? process.env)) return { draft: base, provider: "local" };
  const r = await callTool(FILL_OFFER_TOOL, OFFER_EXTRACTION_PROMPT, text.slice(0, 12_000), deps).catch(() => null);
  if (!r) return { draft: base, provider: "local" };
  try {
    return { draft: mergeLlmOffer(base, r.args, text, dict), provider: r.provider };
  } catch {
    return { draft: base, provider: "local" };
  }
}
