/**
 * Exécution encadrée d'une fonction LLM (section 10) :
 * cache (clé = fonction + hash de l'entrée), schéma zod strict, une seule nouvelle tentative,
 * puis repli (output null => « à classer par un humain »). Le LLM ne note jamais.
 */
import { createHash } from "node:crypto";
import type { z } from "zod";
import type { LlmClient, LlmPrompt } from "./client";

export interface LlmCacheStore {
  get(key: string): Promise<unknown | undefined>;
  set(key: string, functionName: string, output: unknown): Promise<void>;
}

export function llmCacheKey(functionName: string, input: unknown): string {
  const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return `${functionName}:${hash}`;
}

/** Extrait l'objet JSON d'une réponse (tolère les blocs ```json). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const raw = (fenced ? fenced[1] : text).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("pas d'objet JSON");
  return JSON.parse(raw.slice(start, end + 1));
}

export type LlmRunResult<T> =
  | { output: T; fromCache: boolean; calls: number }
  | { output: null; fromCache: false; calls: number; reason: string };

export async function runLlmFunction<T>(opts: {
  functionName: string;
  input: unknown;                 // entrée normalisée, sans donnée personnelle
  prompt: LlmPrompt;
  schema: z.ZodType<T>;
  client: LlmClient | null;
  cache: LlmCacheStore;
}): Promise<LlmRunResult<T>> {
  const key = llmCacheKey(opts.functionName, opts.input);
  const cached = await opts.cache.get(key);
  if (cached !== undefined) {
    const parsed = opts.schema.safeParse(cached);
    if (parsed.success) return { output: parsed.data, fromCache: true, calls: 0 };
  }
  if (!opts.client) return { output: null, fromCache: false, calls: 0, reason: "aucun fournisseur LLM configuré" };

  let calls = 0;
  let lastError = "réponse invalide";
  for (let attempt = 0; attempt < 2; attempt++) {
    calls++;
    try {
      const text = await opts.client.completeJson(opts.prompt);
      const parsed = opts.schema.safeParse(extractJson(text));
      if (parsed.success) {
        await opts.cache.set(key, opts.functionName, parsed.data);
        return { output: parsed.data, fromCache: false, calls };
      }
      lastError = "sortie non conforme au schéma";
    } catch (e) {
      lastError = (e as Error).message;
    }
  }
  return { output: null, fromCache: false, calls, reason: lastError };
}

/** Cache en mémoire (tests, scripts). */
export function memoryCache(): LlmCacheStore & { size(): number } {
  const m = new Map<string, unknown>();
  return {
    get: async (k) => m.get(k),
    set: async (k, _f, o) => void m.set(k, o),
    size: () => m.size,
  };
}
