/** Cascade Gemini → Groq → Mistral → OpenRouter, disjoncteur (cooldown), callText sur les nouveaux fournisseurs. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { callText, callTool, cooldownState, resetCooldowns, trimTurns, type ToolSpec } from "@/lib/ai/llm";

const ENV = { GEMINI_API_KEY: "AIzaSECRETgemini123", GROQ_API_KEY: "gsk_SECRETgroq123", MISTRAL_API_KEY: "SECRETmistral123", OPENROUTER_API_KEY: "sk-or-SECRETrouter123" };
const TOOL: ToolSpec<{ title: string }> = { name: "t", description: "d", parameters: { type: "object", properties: { title: { type: "string" } } }, schema: z.object({ title: z.string() }) };
const who = (url: string) => (url.includes("googleapis") ? "gemini" : url.includes("groq") ? "groq" : url.includes("mistral") ? "mistral" : "openrouter");
const okText = (url: string, text: string) => ({ ok: true, status: 200, json: async () => (who(url) === "gemini" ? { candidates: [{ content: { parts: [{ text }] } }] } : { choices: [{ message: { content: text } }] }) });
const okTool = (url: string) => ({ ok: true, status: 200, json: async () => (who(url) === "gemini"
  ? { candidates: [{ content: { parts: [{ functionCall: { name: "t", args: { title: who(url) } } }] } }] }
  : { choices: [{ message: { tool_calls: [{ function: { name: "t", arguments: JSON.stringify({ title: who(url) }) } }] } }] }) });
const quota = (body = "Rate limit reached", retryAfter: string | null = null) => ({ ok: false, status: 429, text: async () => body, headers: { get: (h: string) => (h === "retry-after" ? retryAfter : null) } });

let warns: string[] = [];
beforeEach(() => {
  resetCooldowns();
  warns = [];
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => { warns.push(a.join(" ")); });
  vi.spyOn(console, "info").mockImplementation((...a: unknown[]) => { warns.push(a.join(" ")); });
});

describe("cascade des 4 fournisseurs", () => {
  it("429 sur Gemini, Groq et Mistral => OpenRouter (appel structuré)", async () => {
    const calls: string[] = [];
    const f = vi.fn(async (url: string) => { calls.push(who(url)); return who(url) === "openrouter" ? okTool(url) : quota(); }) as unknown as typeof fetch;
    const r = await callTool(TOOL, "s", "u", { env: ENV, fetch: f });
    expect(r).toMatchObject({ provider: "openrouter", args: { title: "openrouter" } });
    expect(calls).toEqual(["gemini", "groq", "mistral", "openrouter"]);
    expect(r!.attempts.map((a) => a.provider)).toEqual(["gemini", "groq", "mistral", "openrouter"]);
  });
  it("aucune clé ni URL dans les journaux", async () => {
    const f = vi.fn(async () => { throw new Error(`fetch failed https://generativelanguage.googleapis.com/x?key=${ENV.GEMINI_API_KEY}`); }) as unknown as typeof fetch;
    expect(await callTool(TOOL, "s", "u", { env: ENV, fetch: f })).toBeNull();
    const logs = warns.join("\n");
    for (const k of Object.values(ENV)) expect(logs).not.toContain(k);
    expect(logs).not.toMatch(/https?:\/\//);
  });
  it("Gemini : clé en en-tête (jamais dans l'URL) ; OpenRouter : en-têtes HTTP-Referer et X-Title", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const f = vi.fn(async (url: string, init: RequestInit) => { seen.push({ url, headers: init.headers as Record<string, string> }); return who(url) === "openrouter" ? okText(url, "ok") : quota(); }) as unknown as typeof fetch;
    await callText("s", [{ role: "user", content: "u" }], { env: ENV, fetch: f, maxTokens: 100, temperature: 0 });
    expect(seen[0].url).not.toContain(ENV.GEMINI_API_KEY);
    expect(seen[0].headers["x-goog-api-key"]).toBe(ENV.GEMINI_API_KEY);
    const or = seen.find((s) => who(s.url) === "openrouter")!;
    expect(or.headers).toMatchObject({ "X-Title": "PFE-MATCH", "HTTP-Referer": expect.stringMatching(/^https?:/) });
  });
});

describe("disjoncteur (cooldown)", () => {
  it("fournisseur en 429 sauté à l'appel suivant, puis redevient la tête à l'expiration", async () => {
    let t = 1_000_000;
    const now = () => t;
    const calls: string[] = [];
    let geminiDown = true;
    const f = vi.fn(async (url: string) => { calls.push(who(url)); return who(url) === "gemini" && geminiDown ? quota() : okText(url, who(url)); }) as unknown as typeof fetch;
    const deps = { env: ENV, fetch: f, now, maxTokens: 50, temperature: 0 };

    expect((await callText("s", [{ role: "user", content: "1" }], deps))?.provider).toBe("groq");
    expect(cooldownState(t)).toEqual({ gemini: 60 });
    calls.length = 0;
    expect((await callText("s", [{ role: "user", content: "2" }], deps))?.provider).toBe("groq");
    expect(calls).toEqual(["groq"]); // Gemini sauté immédiatement
    const r2 = await callText("s", [{ role: "user", content: "2b" }], deps);
    expect(r2!.attempts[0]).toMatchObject({ provider: "gemini", skipped: true });

    t += 61_000; // pause expirée
    geminiDown = false;
    calls.length = 0;
    expect((await callText("s", [{ role: "user", content: "3" }], deps))?.provider).toBe("gemini");
    expect(calls).toEqual(["gemini"]);
  });
  it("Retry-After court respecté ; quota journalier => pause longue", async () => {
    const t = 5_000_000;
    const f = vi.fn(async (url: string) => (who(url) === "gemini" ? quota("rate limit", "7") : who(url) === "groq" ? quota("Rate limit reached on tokens per day (TPD)") : okText(url, "ok"))) as unknown as typeof fetch;
    const r = await callText("s", [{ role: "user", content: "u" }], { env: ENV, fetch: f, now: () => t, maxTokens: 50, temperature: 0 });
    expect(r?.provider).toBe("mistral");
    expect(cooldownState(t)).toEqual({ gemini: 7, groq: 3600 });
  });
  it("tous en pause : dernier recours ordonné avant de renvoyer null", async () => {
    const t = 9_000_000;
    let down = true;
    const calls: string[] = [];
    const f = vi.fn(async (url: string) => { calls.push(who(url)); return down ? quota() : okText(url, "ok"); }) as unknown as typeof fetch;
    const deps = { env: ENV, fetch: f, now: () => t, maxTokens: 50, temperature: 0 };
    expect(await callText("s", [{ role: "user", content: "u" }], deps)).toBeNull();
    expect(Object.keys(cooldownState(t))).toEqual(["gemini", "groq", "mistral", "openrouter"]);
    calls.length = 0;
    down = false;
    expect((await callText("s", [{ role: "user", content: "u" }], deps))?.provider).toBe("gemini");
    expect(calls).toEqual(["gemini"]);
  });
});

describe("callText sur Mistral et OpenRouter ; historique réduit", () => {
  it("Mistral seul configuré : texte long renvoyé, max_tokens transmis, prompt système en premier", async () => {
    let body: { model: string; max_tokens: number; messages: { role: string }[] } | null = null;
    const f = vi.fn(async (url: string, init: RequestInit) => { body = JSON.parse(init.body as string); return okText(url, "### Code\n```ts\nconst x = 1;\n```"); }) as unknown as typeof fetch;
    const r = await callText("SYS", [{ role: "user", content: "u" }], { env: { MISTRAL_API_KEY: "k" }, fetch: f, maxTokens: 4096, temperature: 0.4 });
    expect(r).toMatchObject({ provider: "mistral", model: "mistral-small-latest" });
    expect(r!.text).toContain("const x = 1;");
    expect(body!.max_tokens).toBe(4096);
    expect(body!.messages[0]).toEqual({ role: "system", content: "SYS" });
  });
  it("OpenRouter seul configuré : modèle gratuit par défaut, puis modèle de secours si 404", async () => {
    const models: string[] = [];
    const f = vi.fn(async (url: string, init: RequestInit) => {
      const m = JSON.parse(init.body as string).model as string;
      models.push(m);
      return m.endsWith(":free") && models.length === 1 ? { ok: false, status: 404 } : okText(url, "réponse");
    }) as unknown as typeof fetch;
    const r = await callText("s", [{ role: "user", content: "u" }], { env: { OPENROUTER_API_KEY: "k" }, fetch: f, maxTokens: 100, temperature: 0 });
    expect(r?.provider).toBe("openrouter");
    expect(models).toEqual(["meta-llama/llama-3.3-70b-instruct:free", "google/gemma-3-27b-it:free"]);
  });
  it("historique : 6 derniers messages, messages longs tronqués, message courant conservé", () => {
    const turns = [...Array.from({ length: 10 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `m${i} ${"x".repeat(i === 8 ? 5000 : 10)}` })), { role: "user" as const, content: "question" }];
    const out = trimTurns(turns);
    expect(out).toHaveLength(7);
    expect(out[0].content.startsWith("m4")).toBe(true);
    expect(out[4].content.length).toBeLessThan(2100);
    expect(out[4].content).toContain("…[tronqué]…");
    expect(out.at(-1)).toEqual({ role: "user", content: "question" });
  });
});
