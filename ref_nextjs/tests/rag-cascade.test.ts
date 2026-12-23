/** RAG général sur la cascade partagée + continuité du parcours étudiant (marché → idée → code → entretien → offres). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateRag } from "@/lib/agent/groq-client";
import { resetCooldowns } from "@/lib/ai/llm";
import { runConversation, type ChatMessage } from "@/lib/agent/conversation";
import type { RagContext } from "@/lib/agent/rag-retriever";
import { buildMentorFacts, mentorReply } from "@/lib/agent/mentor";
import { marketStats, parseOfferQuery, searchOffers } from "@/lib/agent/offer-search";
import type { RecommendedOffer } from "@/lib/recommendations";
import { scoreCandidate } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules } from "@/lib/scoring/types";

const ctx: RagContext = {
  audience: "student", lang: "fr", pathname: null, targetRole: null, sources: ["market"], trace: [{ source: "market", ms: 3, ok: true }], knowledge: [], guide: null,
  links: [{ label: "Offres", href: "/student/offers" }],
  student: { profile: null, market: { openOffers: 57, topOffers: [{ id: "o1", title: "Stage PFE DevOps Engineer", company: "Intelcia", score: 62.4, applied: false, missing: [{ label: "Kubernetes", pts: 14.5 }] }] }, trends: null, role: null, scenario: null },
};
const good = { title: "Meilleure offre", summary: "Stage PFE DevOps Engineer (Intelcia) : 62,4/100, il te manque Kubernetes (14,5 pts).", sections: [{ heading: "Écart", bullets: ["Kubernetes"] }], actions: [{ label: "Offres", href: "/student/offers" }] };
const who = (url: string) => (url.includes("googleapis") ? "gemini" : url.includes("groq") ? "groq" : url.includes("mistral") ? "mistral" : "openrouter");
const reply = (url: string, json: unknown) => ({ ok: true, status: 200, json: async () => (who(url) === "gemini"
  ? { candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] } }] }
  : { choices: [{ message: { content: JSON.stringify(json) } }] }) });
const ask = (env: Record<string, string>, fetch: typeof globalThis.fetch, now?: () => number) =>
  generateRag({ message: "Quelle offre me correspond ?", history: [], ragContext: ctx, lang: "fr" }, { env, fetch, now });

beforeEach(() => {
  resetCooldowns();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("RAG général : cascade et repli", () => {
  it("429 sur Groq (prioritaire) => Mistral ; fournisseur réel exposé", async () => {
    const f = vi.fn(async (url: string) => (who(url) === "groq" ? { ok: false, status: 429 } : reply(url, good))) as unknown as typeof fetch;
    const r = await ask({ AI_PROVIDER: "groq", GROQ_API_KEY: "g", MISTRAL_API_KEY: "m" }, f);
    expect(r).toMatchObject({ provider: "mistral", answer: { title: "Meilleure offre" } });
    expect(r!.attempts.map((a) => [a.provider, a.ok])).toEqual([["groq", false], ["mistral", true]]);
  });
  it("pas de clé Groq : Gemini répond (JSON natif, clé en en-tête)", async () => {
    let init: RequestInit | null = null;
    const f = vi.fn(async (url: string, i: RequestInit) => { init = i; return reply(url, good); }) as unknown as typeof fetch;
    const r = await ask({ GEMINI_API_KEY: "AIzaKEY" }, f);
    expect(r?.provider).toBe("gemini");
    expect(JSON.parse(init!.body as string).generationConfig.responseMimeType).toBe("application/json");
    expect((init!.headers as Record<string, string>)["x-goog-api-key"]).toBe("AIzaKEY");
  });
  it("cooldown : Groq en 429 est sauté à la requête suivante", async () => {
    const calls: string[] = [];
    const f = vi.fn(async (url: string) => { calls.push(who(url)); return who(url) === "groq" ? { ok: false, status: 429 } : reply(url, good); }) as unknown as typeof fetch;
    const env = { AI_PROVIDER: "groq", GROQ_API_KEY: "g", OPENROUTER_API_KEY: "o" };
    await ask(env, f);
    calls.length = 0;
    expect((await ask(env, f))?.provider).toBe("openrouter");
    expect(calls).toEqual(["openrouter"]);
  });
  it("chiffre inventé : réponse rejetée, fournisseur suivant (ancrage strict)", async () => {
    const f = vi.fn(async (url: string) => reply(url, who(url) === "gemini" ? { ...good, summary: "Ton score serait 91,3/100." } : good)) as unknown as typeof fetch;
    const r = await ask({ GEMINI_API_KEY: "k", GROQ_API_KEY: "g" }, f);
    expect(r?.provider).toBe("groq");
  });
  it("aucun fournisseur ou tous en échec : null => conversation en repli local", async () => {
    const f = vi.fn(async () => ({ ok: false, status: 503 })) as unknown as typeof fetch;
    expect(await ask({ GROQ_API_KEY: "g", MISTRAL_API_KEY: "m" }, f)).toBeNull();
    expect(await ask({}, f)).toBeNull();
    const conv = await runConversation({ message: "Quel est mon meilleur levier pour gagner des places ?", history: [], targetRole: null, audience: "company" }, {
      simHref: () => null, generate: async () => null,
    });
    expect(conv.engine).toBe("local");
  });
  it("conversation : engine et badge reflètent le fournisseur réel", async () => {
    const conv = await runConversation({ message: "Analyse mon profil face au marché et dis-moi quoi améliorer en détail", history: [], targetRole: null, audience: "guest" }, {
      simHref: () => null,
      generate: async () => ({ answer: good, trace: [{ source: "knowledge", ms: 1, ok: true }], ms: 40, engine: "mistral" }),
    });
    expect(conv.engine).toBe("mistral");
    expect(conv.tools.at(-1)).toMatchObject({ id: "groq", label: "Mistral RAG", detail: "mistral" });
  });
});

/* ------------------------------ Parcours enchaîné ------------------------------ */

const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-06-01T00:00:00Z") };
const me: Candidate = { projects: [{ id: "p", name: "API", skills: [{ skill_id: "custom:Docker", evidence: "proven" }], tasks: [], publicRepo: true, pushedAt: cfg.now.toISOString(), commits: 20, isTeam: false, roleText: null }], certifications: [], experiences: [] };
const rules = (req: string[]): OfferRules => ({
  labels: Object.fromEntries(req.map((t) => [`custom:${t}`, t])), weights: { projects: 100, certifications: 0, experiences: 0 },
  projects: { requiredTools: req.map((t) => ({ skill_id: `custom:${t}`, points: 3 })), desiredTools: [], tasks: [], reliability: [] },
  certifications: { categories: [], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
  experiences: { duration: { over24: 5, from12to24: 3, under12: 1 }, missions: [], positionTypes: [], sectors: [] },
});
const offers: RecommendedOffer[] = [["d1", "Stage PFE DevOps Engineer", "devops_platform", ["Docker", "Kubernetes"]], ["a1", "Stage PFE AI Engineer", "ai_ml", ["Python", "LangChain"]]].map(([id, title, domain, req]) => {
  const r = rules(req as string[]);
  return { id: id as string, title: title as string, company: "Intelcia", city: "Casablanca", domain: domain as string, duration: 6, company_id: "c", logo_url: null, image_url: null, deadline_at: null, profile_mode: "standard", published_at: null, rules: r, result: scoreCandidate(r, me, cfg) };
});
const ref = { cities: ["Casablanca", "Autre"], skills: ["Docker", "Kubernetes", "Python", "LangChain"].map((l) => ({ skill_id: `custom:${l}`, label: l, aliases: [] })) };

describe("continuité du parcours étudiant", () => {
  it("marché → idée → code → entretien → offres : kind, engine et outils fidèles, sans perte de contexte", async () => {
    const codeFetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "### Dockerfile\n```dockerfile\nFROM python:3.12-slim\n```" } }] }) })) as unknown as typeof fetch;
    const deps = {
      makeTools: () => { throw new Error("non utilisé"); }, simHref: () => null,
      marketStats: async (m: string) => marketStats(offers, m, ref),
      searchOffers: async (m: string) => searchOffers(offers, parseOfferQuery(m, { ...ref, companies: ["Intelcia"] })),
      mentor: async (q: { kind: "idea" | "code" | "interview"; message: string; history: ChatMessage[]; lang: "fr" | "en" }) =>
        mentorReply({ ...q, facts: buildMentorFacts(offers, q.message, ref, null) }, q.kind === "code" ? { env: { GROQ_API_KEY: "g" }, fetch: codeFetch } : { env: {} }),
    };
    const history: ChatMessage[] = [];
    const say = async (message: string) => {
      const r = await runConversation({ message, history: [...history], targetRole: null, audience: "student" }, deps);
      history.push({ role: "user", content: message }, { role: "assistant", content: [r.answer.title, r.answer.summary, r.answer.body ?? ""].join("\n").slice(0, 1500) });
      return r;
    };
    const steps = [
      await say("Est-ce que Kubernetes est de plus en plus demandé ?"),
      await say("Propose-moi une idée de projet GitHub DevOps"),
      await say("Écris un Dockerfile pour mon API Python"),
      await say("Interroge-moi sur mon projet"),
      await say("J'ai choisi Kubernetes plutôt que docker run parce que j'ai besoin de redémarrages automatiques."),
      await say("Quelles offres DevOps à Casablanca me correspondent ?"),
    ];
    expect(steps.map((s) => s.kind)).toEqual(["market_stats", "mentor_idea", "mentor_code", "mentor_interview", "mentor_interview", "offer_search"]);
    expect(steps.map((s) => s.engine)).toEqual(["local", "local", "groq", "local", "local", "local"]);
    expect(steps[0].tools.map((t) => t.label)).toEqual(["Offres du marché"]);
    expect(steps[2].tools.map((t) => t.label)).toEqual(["Offres du marché", "Mentor GitHub & code"]);
    expect(steps[3].tools.map((t) => t.label)).toContain("Simulation d'entretien");
    expect(steps[4].answer.title).toBe("Simulation d'entretien · question 2");
    expect(steps[4].answer.body).toContain("### Évaluation");
    expect(steps[2].answer.body).toContain("FROM python:3.12-slim");
    expect(steps[5].answer.sections.some((s) => s.heading.includes("Stage PFE DevOps Engineer"))).toBe(true);
  });
});
