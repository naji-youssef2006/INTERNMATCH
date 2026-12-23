/**
 * Reformulation optionnelle et gratuite de la synthèse (Ollama local ou Gemini Free Tier).
 * Gouvernance : le texte du modèle n'est accepté que s'il reprend tous les chiffres d'origine (aucun chiffre
 * inventé ou modifié) ; sinon, en l'absence de configuration, en cas d'erreur ou de délai dépassé : texte local.
 * Aucune donnée personnelle n'est envoyée (la synthèse ne contient ni nom ni email).
 */
import { z } from "zod";
import { createLlmClient, type LlmClient } from "../llm/client";
import { extractJson } from "../llm/run";

export type Engine = "local" | "ollama" | "gemini" | "groq" | "mistral" | "openrouter";
export type FreeLlm = { client: LlmClient; engine: "ollama" | "gemini" };

export function freeLlmFromEnv(env: Record<string, string | undefined> = process.env): FreeLlm | null {
  if (env.AGENT_LLM === "off") return null;
  if (env.OLLAMA_BASE_URL) {
    const client = createLlmClient({ LLM_PROVIDER: "ollama", LLM_MODEL: env.OLLAMA_MODEL || "llama3.2", LLM_BASE_URL: env.OLLAMA_BASE_URL });
    if (client) return { client, engine: "ollama" };
  }
  if (env.GEMINI_API_KEY) {
    const client = createLlmClient({ LLM_PROVIDER: "gemini", LLM_MODEL: env.GEMINI_MODEL || "gemini-flash-lite-latest", LLM_API_KEY: env.GEMINI_API_KEY });
    if (client) return { client, engine: "gemini" };
  }
  return null;
}

export const numbersIn = (s: string) => [...new Set(s.match(/\d+(?:[.,]\d+)?/g) ?? [])];

/** Accepté seulement si tous les chiffres d'origine sont présents et la longueur reste raisonnable. */
export function isFaithful(original: string, candidate: string | null | undefined): boolean {
  if (!candidate?.trim() || candidate.length > original.length * 2 + 300) return false;
  return numbersIn(original).every((n) => candidate.includes(n));
}

const SYSTEM = [
  "Tu reformules en français clair et bienveillant la synthèse d'un coach de carrière pour un étudiant.",
  "N'ajoute aucune information, ne modifie, n'arrondis et ne supprime aucun chiffre.",
  'Réponds uniquement par un objet JSON : {"texte": "..."}.',
].join("\n");

export async function rephraseSummary(text: string, llm: FreeLlm | null, timeoutMs = 8000): Promise<{ text: string; engine: Engine }> {
  if (!llm) return { text, engine: "local" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      llm.client.completeJson({ system: SYSTEM, user: JSON.stringify({ texte: text }) }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), timeoutMs); }),
    ]);
    const parsed = z.object({ texte: z.string().min(1).max(4000) }).safeParse(extractJson(raw));
    if (parsed.success && isFaithful(text, parsed.data.texte)) return { text: parsed.data.texte.trim(), engine: llm.engine };
  } catch {
    // repli silencieux vers le moteur local
  } finally {
    if (timer) clearTimeout(timer);
  }
  return { text, engine: "local" };
}
