/**
 * Couche LLM multi-fournisseur (Gemini, Groq, Mistral, OpenRouter) : appel d'outil structuré (callTool) et texte long
 * (callText), même cascade et même disjoncteur :
 * - ordre de priorité de providerOrder (Gemini en tête par défaut), réévalué à CHAQUE requête ;
 * - fournisseur en pause (429 / quota / clé refusée / panne) sauté immédiatement ; à l'expiration de la pause il est
 *   retenté en premier et redevient la tête ;
 * - si tous sont en pause : dernier recours ordonné, puis null (replis déterministes des appelants) ;
 * - aucune clé ni URL n'est jamais journalisée.
 */
import type { z } from "zod";
import { COOLDOWN, LLM_HISTORY, LLM_TIMEOUT_MS, PROVIDERS, providerOrder, type ProviderId } from "@/config/ai";

type Env = Record<string, string | undefined>;
/** Schéma JSON simple (sous-ensemble commun à OpenAI et Gemini : pas de null ni d'additionalProperties). */
export type JsonSchema = { type: "object" | "string" | "number" | "integer" | "array" | "boolean"; description?: string; enum?: string[]; items?: JsonSchema; properties?: Record<string, JsonSchema>; required?: string[] };
export type ToolSpec<T> = { name: string; description: string; parameters: JsonSchema; schema: z.ZodType<T> };
export type ProviderAttempt = { provider: ProviderId; ok: boolean; error?: string; skipped?: boolean; model?: string; ms?: number };
export type ToolCallResult<T> = { provider: ProviderId; model: string; args: T; attempts: ProviderAttempt[] };
export type ChatTurn = { role: "user" | "assistant"; content: string };
export type TextResult = { provider: ProviderId; model: string; text: string; attempts: ProviderAttempt[] };
export type LlmDeps = {
  env?: Env; fetch?: typeof fetch; timeoutMs?: number; now?: () => number;
  /** Budget de temps TOTAL de la cascade (ms) : au-delà, plus aucun fournisseur n'est essayé et chaque appel est raccourci au temps restant. */
  deadlineMs?: number;
  /** Tous les fournisseurs en pause : renonce aussitôt (pas de « dernier recours »), pour ne jamais bloquer un tour. */
  skipPaused?: boolean;
  /** Reçoit le détail de chaque tentative (succès, échec, ignoré) : sert à journaliser la raison exacte du repli. */
  attemptsSink?: ProviderAttempt[];
};

/* ------------------------------ Disjoncteur (mémoire du processus) ------------------------------ */

const pausedUntil = new Map<string, number>();
const modelKey = (p: ProviderId, m: string) => `${p}:${m}`;
export function resetCooldowns() { pausedUntil.clear(); }
/** Pauses en cours (secondes restantes), pour les journaux et les tests. */
export function cooldownState(now = Date.now()): Record<string, number> {
  return Object.fromEntries([...pausedUntil].filter(([, t]) => t > now).map(([k, t]) => [k, Math.ceil((t - now) / 1000)]));
}
const isPaused = (key: string, now: number) => (pausedUntil.get(key) ?? 0) > now;
/** Fournisseur inutilisable : en pause, ou tous ses modèles inaccessibles (404 mémorisé). */
const blocked = (p: ProviderId, env: Env, at: number) => isPaused(p, at) || PROVIDERS[p].models(env).every((m) => isPaused(modelKey(p, m), at));
const blockedReason = (p: ProviderId, env: Env, at: number) => (isPaused(p, at) ? `en pause (${Math.ceil(((pausedUntil.get(p) ?? at) - at) / 1000)} s)` : "modèle(s) inaccessible(s) (404), en pause");

/** Un fournisseur au moins est utilisable maintenant ? Sinon la raison exacte (clé absente, pauses). */
export function llmStatus(env: Env = process.env, at = Date.now()): { available: boolean; reason: string | null } {
  const order = providerOrder(env);
  if (!order.length) return { available: false, reason: "aucune clé API configurée (ou AI_EXTRACTION=off)" };
  if (order.some((p) => !blocked(p, env, at))) return { available: true, reason: null };
  return { available: false, reason: order.map((p) => `${PROVIDERS[p].label} ${blockedReason(p, env, at)}`).join(" · ") };
}
/** Résumé lisible des tentatives : « Gemini : modèle inaccessible (404) (210 ms) · Mistral : HTTP 402 ». */
export function describeAttempts(attempts: ProviderAttempt[]): string {
  return attempts.filter((a) => !a.ok).map((a) => `${PROVIDERS[a.provider].label} : ${a.error ?? "échec"}${a.ms !== undefined ? ` (${a.ms} ms)` : ""}`).join(" · ");
}
const pause = (key: string, ms: number, now: number) => pausedUntil.set(key, Math.max(pausedUntil.get(key) ?? 0, now + ms));

type Failure = "rate" | "daily" | "auth" | "model" | "failure" | "invalid";
class ProviderError extends Error {
  constructor(message: string, readonly failure: Failure, readonly retryAfterMs: number | null = null) { super(message); }
}
const DAILY = /(per ?day|daily|quotidien|tokens per day|requests per day|\btpd\b|\brpd\b|perday)/i;
const QUOTA = /(rate.?limit|quota|exceeded|resource_exhausted|too many requests|insufficient_quota)/i;
/** Message d'erreur sans URL ni clé (jamais journaliser une clé ou une URL). */
const sanitize = (s: string) => s.replace(/https?:\/\/\S+/g, "[url]").replace(/(key|token|authorization)[=:]\s*\S+/gi, "$1=[masqué]").replace(/\b(sk|gsk|AIza)[\w-]{8,}/g, "[clé]").slice(0, 160);

function classify(status: number, body: string, retryAfter: string | null): ProviderError {
  const ra = retryAfter && /^\d+(\.\d+)?$/.test(retryAfter.trim()) ? Number(retryAfter) * 1000 : null;
  if (status === 429 || QUOTA.test(body)) return new ProviderError(`quota / rate limit (${status})`, DAILY.test(body) ? "daily" : "rate", ra);
  if (status === 401 || status === 403) return new ProviderError(`clé refusée (${status})`, "auth");
  if (status === 404) return new ProviderError(`modèle inaccessible (${status})`, "model");
  return new ProviderError(`HTTP ${status}`, "failure");
}
function cooldownFor(e: ProviderError, env: Env): number {
  if (e.failure === "rate") return e.retryAfterMs !== null && e.retryAfterMs <= COOLDOWN.maxRetryAfterMs ? Math.max(1000, e.retryAfterMs) : COOLDOWN.rateLimitMs(env);
  if (e.failure === "daily") return e.retryAfterMs !== null && e.retryAfterMs > COOLDOWN.maxRetryAfterMs ? e.retryAfterMs : COOLDOWN.dailyQuotaMs(env);
  if (e.failure === "auth") return COOLDOWN.authMs;
  if (e.failure === "failure") return COOLDOWN.failureMs;
  return 0; // réponse invalide : pas de pause (le fournisseur fonctionne)
}

async function post(doFetch: typeof fetch, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
    if (!res.ok) {
      const text = await (res as Response).text?.().catch(() => "") ?? "";
      throw classify(res.status, text, (res as Response).headers?.get?.("retry-after") ?? null);
    }
    return await res.json();
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError((e as Error)?.name === "AbortError" ? "délai dépassé" : `réseau : ${sanitize((e as Error)?.message ?? "erreur")}`, "failure");
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------ Requêtes par type d'API ------------------------------ */

type Request = { system: string; turns: ChatTurn[]; tool?: { name: string; description: string; parameters: JsonSchema }; maxTokens?: number; temperature: number; json?: boolean };
type Output = { args?: unknown; text?: string };

function openAiBody(p: ProviderId, model: string, r: Request) {
  return {
    model, temperature: r.temperature,
    ...(r.maxTokens ? { max_tokens: r.maxTokens } : {}),
    ...(p === "groq" && model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
    ...(r.json ? { response_format: { type: "json_object" } } : {}),
    // Prompt système stable en premier : favorise le cache de prompt des fournisseurs.
    messages: [{ role: "system", content: r.system }, ...r.turns],
    ...(r.tool ? {
      tools: [{ type: "function", function: { name: r.tool.name, description: r.tool.description, parameters: r.tool.parameters } }],
      tool_choice: p === "mistral" ? "any" : { type: "function", function: { name: r.tool.name } },
    } : {}),
  };
}
function geminiBody(r: Request) {
  return {
    systemInstruction: { parts: [{ text: r.system }] },
    contents: r.turns.map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.content }] })),
    ...(r.tool ? {
      tools: [{ functionDeclarations: [{ name: r.tool.name, description: r.tool.description, parameters: r.tool.parameters }] }],
      toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [r.tool.name] } },
    } : {}),
    generationConfig: { temperature: r.temperature, ...(r.maxTokens ? { maxOutputTokens: r.maxTokens } : {}), ...(r.json ? { responseMimeType: "application/json" } : {}) },
  };
}
function readOutput(api: "openai" | "gemini", body: unknown, r: Request): Output {
  if (api === "gemini") {
    const parts = (body as { candidates?: { content?: { parts?: { text?: string; functionCall?: { name?: string; args?: unknown } }[] } }[] }).candidates?.[0]?.content?.parts ?? [];
    if (r.tool) {
      const call = parts.find((x) => x.functionCall?.name === r.tool!.name)?.functionCall;
      if (!call?.args) throw new ProviderError("aucun appel d'outil", "invalid");
      return { args: call.args };
    }
    const text = parts.map((x) => x.text ?? "").join("").trim();
    if (!text) throw new ProviderError("réponse vide", "invalid");
    return { text };
  }
  const msg = (body as { choices?: { message?: { content?: string; tool_calls?: { function?: { name?: string; arguments?: string } }[] } }[] }).choices?.[0]?.message;
  if (r.tool) {
    const raw = msg?.tool_calls?.find((c) => c.function?.name === r.tool!.name)?.function?.arguments;
    if (!raw) throw new ProviderError("aucun appel d'outil", "invalid");
    try { return { args: JSON.parse(raw) }; } catch { throw new ProviderError("arguments illisibles", "invalid"); }
  }
  const text = msg?.content?.trim();
  if (!text) throw new ProviderError("réponse vide", "invalid");
  return { text };
}

/* ------------------------------ Cascade commune ------------------------------ */

async function cascade<T>(r: Request, deps: LlmDeps, accept: (o: Output) => T): Promise<{ provider: ProviderId; model: string; value: T; attempts: ProviderAttempt[] } | null> {
  const env = deps.env ?? process.env;
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const order = providerOrder(env);
  if (!order.length) return null;
  const attempts: ProviderAttempt[] = [];
  const done = <V>(v: V): V => { deps.attemptsSink?.push(...attempts); return v; };
  const start = now();
  const deadline = deps.deadlineMs ? start + deps.deadlineMs : Infinity;
  const active = order.filter((p) => !blocked(p, env, start));
  for (const p of order) if (!active.includes(p)) attempts.push({ provider: p, ok: false, skipped: true, error: blockedReason(p, env, start) });
  if (!active.length && deps.skipPaused) {
    console.warn(`[ai] tous les fournisseurs sont en pause (${describeAttempts(attempts)}) : repli déterministe immédiat`);
    return done(null);
  }
  // Tous en pause : dernier recours ordonné plutôt qu'abandonner sans vérifier (borné par le budget de temps).
  const plan = active.length ? active : order;
  if (!active.length) attempts.length = 0;

  for (const provider of plan) {
    const cfg = PROVIDERS[provider];
    if (now() >= deadline) { attempts.push({ provider, ok: false, skipped: true, error: "budget de temps épuisé" }); continue; }
    const key = env[cfg.keyEnv]!.trim();
    const models = [...new Set(cfg.models(env))];
    const usable = models.filter((m) => !isPaused(modelKey(provider, m), now()));
    let lastError: ProviderError | null = null;
    let budgetCut = false;
    const t0 = now();
    for (const model of usable.length ? usable : models) {
      const configured = deps.timeoutMs ?? LLM_TIMEOUT_MS;
      const left = deadline - now();
      if (left <= 0) break;
      const timeout = Math.max(300, Math.min(configured, left));
      try {
        const body = await post(doFetch, cfg.url(model), cfg.headers(key, env), cfg.api === "gemini" ? geminiBody(r) : openAiBody(provider, model, r), timeout);
        const value = accept(readOutput(cfg.api, body, r));
        attempts.push({ provider, ok: true, model, ms: Math.round(now() - t0) });
        if (provider !== order[0]) console.info(`[ai] réponse via ${cfg.label} (${model}) ; pauses : ${JSON.stringify(cooldownState(now()))}`);
        return done({ provider, model, value, attempts });
      } catch (e) {
        lastError = e instanceof ProviderError ? e : new ProviderError("réponse invalide", "invalid");
        budgetCut = timeout < configured && lastError.message === "délai dépassé";
        if (lastError.failure === "model") { pause(modelKey(provider, model), COOLDOWN.modelMissingMs, now()); continue; }
        break; // quota, clé, panne : fournisseur suivant (les autres modèles du même compte échoueraient aussi)
      }
    }
    const err = lastError ?? new ProviderError("budget de temps épuisé", "invalid");
    // Un délai raccourci par notre propre budget n'est pas une panne du fournisseur : pas de pause.
    const ms = budgetCut ? 0 : cooldownFor(err, env);
    if (ms > 0) pause(provider, ms, now());
    attempts.push({ provider, ok: false, error: budgetCut ? "délai dépassé (budget court)" : err.message, ms: Math.round(now() - t0) });
    console.warn(`[ai] ${cfg.label} : ${err.message}${ms ? ` → pause ${Math.round(ms / 1000)} s` : ""} ; fournisseur suivant`);
  }
  console.warn(`[ai] aucun fournisseur disponible : repli déterministe (${describeAttempts(attempts)})`);
  return done(null);
}

/** Historique : 6 derniers messages, chacun tronqué (début et fin conservés) ; message courant borné. */
export function trimTurns(turns: ChatTurn[], o = LLM_HISTORY): ChatTurn[] {
  if (!turns.length) return [];
  const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, Math.floor(max * 0.75))}\n…[tronqué]…\n${s.slice(-Math.floor(max * 0.2))}`);
  const current = turns[turns.length - 1];
  const history = turns.slice(0, -1).slice(-o.maxTurns).map((t) => ({ role: t.role, content: cut(t.content, o.maxCharsPerTurn) }));
  return [...history, { role: current.role, content: cut(current.content, o.maxCurrentChars) }];
}

/** Erreur de validation de l'appelant : fournisseur suivant, sans pause (le fournisseur fonctionne). */
export class InvalidLlmOutput extends Error {}

/**
 * Réponse JSON (mode json_object / responseMimeType) validée par `accept` : une réponse rejetée (JSON invalide,
 * schéma, chiffres non ancrés...) fait passer au fournisseur suivant. null si aucun fournisseur ne convient.
 */
export async function callJson<T>(system: string, turns: ChatTurn[], o: LlmDeps & { maxTokens: number; temperature: number; maxCurrentChars?: number },
  accept: (json: unknown) => T): Promise<{ provider: ProviderId; model: string; value: T; attempts: ProviderAttempt[] } | null> {
  return cascade({ system, turns: trimTurns(turns, { ...LLM_HISTORY, maxCurrentChars: o.maxCurrentChars ?? LLM_HISTORY.maxCurrentChars }), maxTokens: o.maxTokens, temperature: o.temperature, json: true }, o, (out) => {
    let json: unknown;
    try { json = JSON.parse(out.text ?? ""); } catch { throw new ProviderError("JSON invalide", "invalid"); }
    try { return accept(json); } catch (e) { throw new ProviderError(e instanceof InvalidLlmOutput ? e.message : "réponse rejetée", "invalid"); }
  });
}

/** Appel d'outil structuré ; arguments TOUJOURS validés par le schéma zod de l'appelant. null si aucun fournisseur. */
export async function callTool<T>(tool: ToolSpec<T>, system: string, user: string, deps: LlmDeps = {}): Promise<ToolCallResult<T> | null> {
  const r = await cascade({ system, turns: [{ role: "user", content: user }], tool, temperature: 0 }, deps, (o) => {
    const parsed = tool.schema.safeParse(o.args);
    if (!parsed.success) throw new ProviderError("arguments invalides", "invalid");
    return parsed.data;
  });
  return r ? { provider: r.provider, model: r.model, args: r.value, attempts: r.attempts } : null;
}

/** Texte long (Markdown, code) ; historique réduit aux 6 derniers messages. null si aucun fournisseur. */
export async function callText(system: string, turns: ChatTurn[], o: LlmDeps & { maxTokens: number; temperature: number }): Promise<TextResult | null> {
  const r = await cascade({ system, turns: trimTurns(turns), maxTokens: o.maxTokens, temperature: o.temperature }, o, (out) => out.text!);
  return r ? { provider: r.provider, model: r.model, text: r.value, attempts: r.attempts } : null;
}

