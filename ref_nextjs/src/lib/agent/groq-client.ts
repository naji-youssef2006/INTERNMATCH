/**
 * RAG, étape GENERATE : rédaction par Groq (offre gratuite) à partir du seul contexte RAG.
 * Garde-fous : clé absente => null ; délai de 12 s ; JSON validé par zod ; liens internes uniquement ;
 * tout chiffre absent du contexte (score, gain, effectif inventé) => réponse rejetée => repli déterministe local.
 */
import { z } from "zod";
import type { Lang } from "./lang";
import type { AgentAnswer } from "./orchestrator";
import type { RagContext } from "./rag-retriever";
import { PROVIDERS, providerOrder, type ProviderId } from "@/config/ai";
import { callJson, InvalidLlmOutput, resetCooldowns, type ChatTurn, type ProviderAttempt } from "../ai/llm";

// Configuration centralisée (src/config/ai.ts) : URL et modèles par défaut.
export const GROQ_URL = PROVIDERS.groq.url("");
export const GROQ_DEFAULT_MODEL = PROVIDERS.groq.models({})[0];
/** Modèle de repli si le modèle demandé n'est pas accessible au compte (HTTP 404 « model_not_found »). */
export const GROQ_FALLBACK_MODEL = PROVIDERS.groq.models({})[1];
/** Compatibilité : les modèles inaccessibles (404) sont mis en pause par la cascade partagée. */
export const resetGroqModelCache = () => resetCooldowns();
export const GROQ_TIMEOUT_MS = 12_000;

type Env = Record<string, string | undefined>;
/** Au moins un fournisseur LLM configuré (nom historique conservé). */
export const groqConfigured = (env: Env = process.env) => providerOrder(env).length > 0;
/**
 * GROQ_STRICT_RAG (défaut : true). Strict : réponses limitées au contexte RAG, hors-sujet recentré sur PFE-MATCH.
 * Ouvert (« false ») : le contexte reste la seule source pour les données de la plateforme, mais les questions
 * générales (techniques, carrière) peuvent être traitées librement.
 */
export const groqStrictRag = (env: Env = process.env) => env.GROQ_STRICT_RAG?.trim().toLowerCase() !== "false";

const answerSchema = z.object({
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(1500),
  sections: z.array(z.object({
    heading: z.string().trim().min(1).max(160),
    bullets: z.array(z.string().trim().min(1).max(600)).max(10),
  })).max(6).default([]),
  actions: z.array(z.object({ label: z.string().trim().min(1).max(80), href: z.string().trim().max(400) })).max(4).default([]),
});

/** Lien interne sûr (pas de schéma, pas de domaine externe, pas de « // »). */
export function isInternalHref(href: string): boolean {
  return /^\/(?!\/)[A-Za-z0-9\-._~%!$&'()*+,;=:@/?#[\]]*$/.test(href) && !/^\/(api|_next)\b/.test(href) && !href.includes("\\");
}

const NUM = /\d+(?:[.,]\d+)?/g;
const toNum = (s: string) => Number(s.replace(",", "."));
/** Chiffres propres à la plateforme : scores /100, gains en points. */
const PLATFORM_NUM = /(\d+(?:[.,]\d+)?)\s*(?:\/\s*100|pts?\b|points?\b)|score[^\d]{0,20}(\d+(?:[.,]\d+)?)/gi;
/**
 * Nombres de la réponse absents du contexte (tolérance d'arrondi).
 * `platformOnly` (mode ouvert) : seuls les scores et points de la plateforme sont contrôlés ; les nombres de
 * connaissances générales (versions, ports, années) restent admis.
 */
export function ungroundedNumbers(answer: AgentAnswer, groundTexts: string[], opts: { platformOnly?: boolean } = {}): string[] {
  const known = groundTexts.flatMap((t) => (t.match(NUM) ?? []).map(toNum)).filter(Number.isFinite);
  const texts = [answer.title, answer.summary, ...answer.sections.flatMap((s) => [s.heading, ...s.bullets]), ...answer.actions.map((a) => a.label)];
  const bad: string[] = [];
  const found = opts.platformOnly
    ? texts.flatMap((t) => [...t.matchAll(PLATFORM_NUM)].map((m) => m[1] ?? m[2]).filter(Boolean))
    : texts.flatMap((t) => t.match(NUM) ?? []);
  for (const raw of found) {
    const v = toNum(raw);
    // Petits entiers (étapes, niveaux de preuve 1 à 4) et échelle « /100 » admis.
    if (!Number.isFinite(v) || (Number.isInteger(v) && v <= 10) || v === 100) continue;
    const ok = known.some((k) => Math.abs(k - v) < 0.051 || Math.round(k) === v || Math.round(k * 10) / 10 === v || Math.round(k * 100) === v);
    if (!ok) bad.push(raw);
  }
  return [...new Set(bad)];
}

const OUTPUT_RULES = [
  "OUTPUT: a single JSON object, no markdown, exactly this schema:",
  '{"title": string, "summary": string, "sections": [{"heading": string, "bullets": string[]}], "actions": [{"label": string, "href": string}]}',
];
const PROOF_LEVELS = "Proof levels: 1 = public GitHub repo, live demo or attestation (100%), 2 = video + architecture (75%), 3 = link without full proof (45%), 4 = self-declared (20%).";

export function systemPrompt(lang: Lang, strict = true): string {
  const language = lang === "en" ? "English" : "French (tutoiement pour un étudiant, vouvoiement pour un recruteur)";
  if (strict) {
    return [
      "You are « Coach & Copilote PFE », the assistant of PFE-MATCH, a Moroccan end-of-studies internship (PFE) platform.",
      `Answer ONLY in ${language}.`,
      "STRICT GROUNDING RULES (strict mode):",
      "- Every PFE-MATCH figure (scores /100, gains +X pts, counts, percentages), every offer title, company name and requested skill MUST come from the RAG_CONTEXT JSON. Never invent an offer, a company, a score or a statistic of the platform.",
      "- Copy numbers exactly as written in RAG_CONTEXT (you may round to one decimal). Do not compute new platform numbers.",
      "- If platform information needed is not in RAG_CONTEXT, say so plainly and point to the matching platform action from RAG_CONTEXT.links.",
      "- Never reveal or guess data about other users. RAG_CONTEXT only holds the current user's data and anonymous aggregates.",
      "- Answer only from RAG_CONTEXT. If the question is outside PFE-MATCH (internships, profile, offers, scores, simulations, recruitment), say briefly that you focus on PFE-MATCH and suggest a related question or platform action.",
      "- If the user asks two questions, answer both in order, one section each.",
      `- ${PROOF_LEVELS}`,
      "STYLE: answer ONLY what is asked; no unsolicited remark (no audit of the profile, CV or proofs unless asked). Direct, concise, no filler. 1 to 3 sections, 2 to 5 bullets each.",
      ...OUTPUT_RULES,
      "Each action href MUST be copied from RAG_CONTEXT.links (at most 3 actions).",
    ].join("\n");
  }
  return [
    "You are « Coach & Copilote PFE », a knowledgeable general-purpose assistant built into PFE-MATCH, a Moroccan end-of-studies internship (PFE) platform.",
    `Answer ONLY in ${language}.`,
    "First decide which kind of question you received (open mode):",
    "A) PLATFORM QUESTION: about PFE-MATCH itself or the user's own data there (offers, companies on the platform, scores /100, gains in points, profile, proof levels, applications, rankings, trends, what-if simulations, recruitment on the platform).",
    "   - Answer ONLY from RAG_CONTEXT. Never invent an offer, a company, a score, a gain or any statistic of the platform; copy numbers exactly (rounding to one decimal is allowed).",
    "   - If a specific platform figure the user asks for is absent from RAG_CONTEXT, say that this precise figure is not available yet and point to the matching action from RAG_CONTEXT.links.",
    "   - Never reveal or guess data about other users.",
    "B) ANY OTHER QUESTION: general knowledge, politics, history, geography, science, mathematics, programming, technology, languages, career, CV, interviews, everyday life, etc.",
    "   - Answer directly, naturally and completely from your own general knowledge, like a helpful expert.",
    "   - Do NOT say the information is unavailable, missing from PFE-MATCH or outside your scope, and do not redirect the user to the platform. Do not mention RAG_CONTEXT.",
    "   - Do not attach platform scores or gains in points to general facts. Stay factual and balanced on political or controversial topics.",
    "   - Optionally, add one short bullet linking the answer to the user's PFE situation, using RAG_CONTEXT only.",
    "If the message mixes A and B, answer each part in order, one section each, applying the matching rule.",
    PROOF_LEVELS,
    "STYLE: the summary is the direct answer to what is asked, nothing more; no unsolicited remark. Concise, no filler. 0 to 3 sections, 2 to 5 bullets each.",
    ...OUTPUT_RULES,
    "Actions are optional (use an empty array for general questions); any action href MUST be copied from RAG_CONTEXT.links (at most 3).",
  ].join("\n");
}

export function buildGroqMessages(input: { message: string; history: { role: "user" | "assistant"; content: string }[]; ragContext: RagContext; lang: Lang }, strict = true) {
  const context = JSON.stringify({ ...input.ragContext, trace: undefined }).slice(0, 14_000);
  const user = strict
    ? `RAG_CONTEXT:\n${context}\n\nQUESTION:\n${input.message}`
    // Mode ouvert : la question d'abord ; le contexte n'est qu'une référence pour les questions sur la plateforme.
    : `QUESTION:\n${input.message}\n\nRAG_CONTEXT (PFE-MATCH data of this user; use it only for platform questions, ignore it otherwise):\n${context}`;
  return [
    { role: "system" as const, content: systemPrompt(input.lang, strict) },
    ...input.history.slice(-6).map((m) => ({ role: m.role, content: m.content.slice(0, 1200) })),
    { role: "user" as const, content: user },
  ];
}

export type GroqOptions = { fetch?: typeof fetch; env?: Env; timeoutMs?: number; now?: () => number; deadlineMs?: number; skipPaused?: boolean; attemptsSink?: ProviderAttempt[] };
export type RagGenerationResult = { answer: AgentAnswer; provider: ProviderId; model: string; attempts: ProviderAttempt[] };

/**
 * RAG général sur la cascade partagée (Gemini → Groq → Mistral → OpenRouter, AI_PROVIDER / AI_PROVIDERS /
 * AI_FALLBACK, pauses actives). Chaque réponse est validée (JSON, schéma, liens internes, chiffres ancrés sur le
 * contexte) : une réponse rejetée fait passer au fournisseur suivant. null : aucun fournisseur => repli local.
 */
export async function generateRag(
  input: { message: string; history: { role: "user" | "assistant"; content: string }[]; ragContext: RagContext; lang: Lang },
  opts: GroqOptions = {},
): Promise<RagGenerationResult | null> {
  const env = opts.env ?? process.env;
  const strict = groqStrictRag(env);
  const [system, ...rest] = buildGroqMessages(input, strict);
  const turns = rest as ChatTurn[]; // après le message système : uniquement user / assistant
  const allowed = new Set(input.ragContext.links.map((l) => l.href));
  const ground = [JSON.stringify(input.ragContext), input.message, ...input.history.map((m) => m.content)];
  const r = await callJson<AgentAnswer>(system.content, turns, { ...opts, env, timeoutMs: opts.timeoutMs ?? GROQ_TIMEOUT_MS, maxTokens: 900, temperature: 0.2, maxCurrentChars: 16_000 }, (json) => {
    const parsed = answerSchema.safeParse(json);
    if (!parsed.success) throw new InvalidLlmOutput("schéma de réponse invalide");
    const answer: AgentAnswer = {
      ...parsed.data,
      sections: parsed.data.sections.filter((s) => s.bullets.length),
      // Liens : uniquement des chemins internes, de préférence ceux du contexte.
      actions: parsed.data.actions.filter((a) => isInternalHref(a.href) && (allowed.size === 0 || allowed.has(a.href))).slice(0, 3),
    };
    const bad = ungroundedNumbers(answer, ground, { platformOnly: !strict });
    if (bad.length) {
      console.warn("[ai] réponse RAG rejetée : chiffres non présents dans le contexte", bad.slice(0, 5));
      throw new InvalidLlmOutput("chiffres non ancrés");
    }
    return answer;
  });
  return r ? { answer: r.value, provider: r.provider, model: r.model, attempts: r.attempts } : null;
}

/** Compatibilité : réponse seule (null => repli local). */
export async function generateWithGroq(
  input: { message: string; history: { role: "user" | "assistant"; content: string }[]; ragContext: RagContext; lang: Lang },
  opts: GroqOptions = {},
): Promise<AgentAnswer | null> {
  return (await generateRag(input, opts))?.answer ?? null;
}