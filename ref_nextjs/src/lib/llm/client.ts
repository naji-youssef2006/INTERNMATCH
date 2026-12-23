/**
 * Interface LlmClient (section 10) : fournisseur interchangeable, appels serveur uniquement, temperature 0.
 * Fournisseurs : gemini | anthropic | ollama (LLM_PROVIDER, LLM_MODEL, LLM_API_KEY, LLM_BASE_URL pour ollama).
 */
export type LlmPrompt = { system: string; user: string };

export interface LlmClient {
  readonly name: string;
  /** Renvoie le texte brut de la réponse (JSON attendu). */
  completeJson(prompt: LlmPrompt): Promise<string>;
}

const TIMEOUT_MS = 30_000;

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  return res.json();
}

function gemini(model: string, key: string): LlmClient {
  return {
    name: `gemini:${model}`,
    async completeJson({ system, user }) {
      const j = (await post(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        { "x-goog-api-key": key },
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: { temperature: 0, responseMimeType: "application/json" },
        },
      )) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      return j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    },
  };
}

function anthropic(model: string, key: string): LlmClient {
  return {
    name: `anthropic:${model}`,
    async completeJson({ system, user }) {
      const j = (await post(
        "https://api.anthropic.com/v1/messages",
        { "x-api-key": key, "anthropic-version": "2023-06-01" },
        { model, max_tokens: 1024, temperature: 0, system, messages: [{ role: "user", content: user }] },
      )) as { content?: { type: string; text?: string }[] };
      return j.content?.filter((c) => c.type === "text").map((c) => c.text ?? "").join("") ?? "";
    },
  };
}

function ollama(model: string, baseUrl: string): LlmClient {
  return {
    name: `ollama:${model}`,
    async completeJson({ system, user }) {
      const j = (await post(`${baseUrl.replace(/\/$/, "")}/api/chat`, {}, {
        model, stream: false, format: "json", options: { temperature: 0 },
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
      })) as { message?: { content?: string } };
      return j.message?.content ?? "";
    },
  };
}

/** Client configuré, ou null si aucun fournisseur (repli : « à classer par un humain »). */
export function createLlmClient(env: Record<string, string | undefined> = process.env): LlmClient | null {
  const provider = (env.LLM_PROVIDER ?? "").trim().toLowerCase();
  const model = (env.LLM_MODEL ?? "").trim();
  const key = (env.LLM_API_KEY ?? "").trim();
  if (!provider || !model) return null;
  if (provider === "gemini" && key) return gemini(model, key);
  if (provider === "anthropic" && key) return anthropic(model, key);
  if (provider === "ollama") return ollama(model, env.LLM_BASE_URL || "http://localhost:11434");
  return null;
}
