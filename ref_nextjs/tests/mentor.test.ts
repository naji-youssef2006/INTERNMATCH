/** Mentor GitHub / code / entretien : routage, blocs de code longs préservés, simulation d'entretien, garde-fous. */
import { describe, expect, it, vi } from "vitest";
import { buildMentorFacts, ideaMarkdown, mentorKind, mentorReply, stripUngroundedPlatformClaims, type MentorFacts } from "@/lib/agent/mentor";
import { runConversation, type ChatMessage } from "@/lib/agent/conversation";
import { parseRich } from "@/lib/rich-text";
import type { RecommendedOffer } from "@/lib/recommendations";
import { scoreCandidate } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules } from "@/lib/scoring/types";

const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-06-01T00:00:00Z") };
const me: Candidate = { projects: [{ id: "p", name: "API", skills: [{ skill_id: "custom:Python", evidence: "proven" }], tasks: [], publicRepo: true, pushedAt: cfg.now.toISOString(), commits: 20, isTeam: false, roleText: null }], certifications: [], experiences: [] };
const rules = (req: string[], opt: string[]): OfferRules => ({
  labels: Object.fromEntries([...req, ...opt].map((t) => [`custom:${t}`, t])),
  weights: { projects: 100, certifications: 0, experiences: 0 },
  projects: { requiredTools: req.map((t) => ({ skill_id: `custom:${t}`, points: 3 })), desiredTools: opt.map((t) => ({ skill_id: `custom:${t}`, points: 1 })), tasks: [], reliability: [] },
  certifications: { categories: [], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
  experiences: { duration: { over24: 5, from12to24: 3, under12: 1 }, missions: [], positionTypes: [], sectors: [] },
});
const offer = (id: string, title: string, company: string, domain: string, req: string[], opt: string[] = []): RecommendedOffer => {
  const r = rules(req, opt);
  return { id, title, company, city: "Casablanca", domain, duration: 6, company_id: "c", logo_url: null, image_url: null, deadline_at: null, profile_mode: "standard", published_at: null, rules: r, result: scoreCandidate(r, me, cfg) };
};
const offers = [
  offer("a1", "Stage PFE AI Engineer (GenAI & Python)", "Intelcia", "ai_ml", ["Python", "LangChain", "FastAPI"], ["Docker"]),
  offer("a2", "Stage PFE IA & Agentic AI (LLMs & RAG)", "NEXOTEK", "ai_ml", ["Python", "LangChain"], ["Docker"]),
  offer("d1", "Stage PFE DevOps Engineer", "Intelcia", "devops_platform", ["Docker", "Kubernetes"]),
];
const ref = { cities: ["Casablanca", "Autre"], skills: ["Python", "LangChain", "FastAPI", "Docker", "Kubernetes"].map((l) => ({ skill_id: `custom:${l}`, label: l, aliases: [] })) };
const facts = buildMentorFacts(offers, "Propose-moi une idée de projet GitHub en IA avec RAG", ref, null);

describe("routage du mentor", () => {
  it("idée, code, entretien, poursuite et fin d'entretien ; question ordinaire ignorée", () => {
    expect(mentorKind("Propose-moi une idée de projet GitHub en IA", [])).toBe("idea");
    expect(mentorKind("Écris un Dockerfile pour mon API FastAPI", [])).toBe("code");
    expect(mentorKind("J'ai cette erreur : TypeError: cannot read properties of undefined", [])).toBe("code");
    expect(mentorKind("Interroge-moi sur mon projet RAG", [])).toBe("interview");
    const h: ChatMessage[] = [{ role: "assistant", content: "Simulation d'entretien · question 1\nPourquoi..." }];
    expect(mentorKind("J'ai choisi pgvector car...", h)).toBe("interview");
    expect(mentorKind("stop", h)).toBe("interview_stop");
    expect(mentorKind("Quelles offres data à Casablanca ?", [])).toBeNull();
  });
});

describe("faits réels et garde-fous", () => {
  it("faits issus des offres : écarts, offre la plus proche, fréquences", () => {
    expect(facts.domain).toBe("ai_ml");
    expect(facts.learnFirst.map((x) => x.label)).toEqual(["LangChain", "FastAPI"]);
    expect(facts.bestOffer?.title).toBe("Stage PFE IA & Agentic AI (LLMs & RAG)");
    expect(facts.topTools.find((t) => t.label === "Python")).toEqual({ label: "Python", required: 2, desired: 0 });
  });
  it("idée (sans LLM) : flux court problème → étapes → technologies, rien de non demandé", () => {
    const m = ideaMarkdown("Propose-moi une idée de projet GitHub en IA avec RAG", facts, "fr");
    expect(m.title).toBe("Assistant RAG métier sur documentation interne");
    expect(m.body.split("\n").slice(0, 3)).toEqual(["### Assistant RAG métier sur documentation interne", expect.stringMatching(/^\*\*Problème & objectif\*\* : /), "**Étapes**"]);
    expect(m.body).toMatch(/\n1\. .*\n2\. /);
    expect(m.body).toMatch(/\*\*Technologies\*\* : Python, LangChain/);
    for (const s of ["Alternatives", "Workflow", "Piliers", "Architecture", "```", "Demande dans la base", "écarts", "Offre la plus proche"]) expect(m.body).not.toContain(s);
  });
  it("idée : alternative, workflow ou demande du marché ajoutés seulement sur demande ; chiffres réels", () => {
    const m = ideaMarkdown("Idée de projet RAG avec une alternative, le workflow Claude et la demande du marché", facts, "fr");
    for (const s of ["**Alternatives**", "RAG plutôt que fine-tuning", "**Workflow**", "Claude Code", "LangChain : 2/2 offres (2 indispensable, 0 souhaitable)"]) expect(m.body).toContain(s);
    expect(m.body).not.toContain("**Piliers**");
    expect(stripUngroundedPlatformClaims(m.body, facts).removed).toBe(0);
  });
  it("ligne chiffrée sur les offres absente des faits : retirée ; code intact", () => {
    const md = "Kubernetes apparaît dans 40 offres.\nPython : 2/2 offres.\n```yaml\nreplicas: 40 offres\n```";
    const r = stripUngroundedPlatformClaims(md, facts);
    expect(r.removed).toBe(1);
    expect(r.text).not.toContain("40 offres.");
    expect(r.text).toContain("Python : 2/2 offres.");
    expect(r.text).toContain("replicas: 40 offres");
  });
});

describe("génération de code longue (LLM simulé)", () => {
  const code = Array.from({ length: 220 }, (_, i) => `    result_${i} = compute(${i})  # ligne ${i}`).join("\n");
  const md = `### Correctif\nLa cause : \`None\` non géré.\n\n\`\`\`python\ndef main():\n${code}\n\`\`\`\n\n### Tester\n- \`pytest -q\``;
  const fetchOk = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: md } }] }) })) as unknown as typeof fetch;
  it("réponse riche préservée intégralement (bloc de 220+ lignes), routée par la conversation", async () => {
    const r = await runConversation({ message: "Corrige ce code Python qui plante", history: [], targetRole: null, audience: "student" }, {
      makeTools: () => { throw new Error("non utilisé"); }, simHref: () => null,
      mentor: (q) => mentorReply({ ...q, facts }, { env: { GROQ_API_KEY: "g" }, fetch: fetchOk }),
    });
    expect(r.kind).toBe("mentor_code");
    expect(r.engine).toBe("groq");
    expect(r.answer.body).toBe(md);
    const block = parseRich(r.answer.body!).find((b) => b.type === "code");
    expect(block).toMatchObject({ type: "code", lang: "python" });
    expect((block as { code: string }).code.split("\n")).toHaveLength(221);
    expect(r.tools.map((t) => t.label)).toContain("Mentor GitHub & code");
    const body = JSON.parse((fetchOk as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body as string);
    expect(body.max_tokens).toBe(4096);
    expect(body.messages[0].content).toContain("PLATFORM_FACTS");
  });
});

describe("simulation d'entretien", () => {
  const deps = { makeTools: () => { throw new Error("non utilisé"); }, simHref: () => null, mentor: (q: Omit<Parameters<typeof mentorReply>[0], "facts">) => mentorReply({ ...q, facts }, { env: {} }) };
  it("démarrage : rôle de Tech Lead, question ciblée sur l'architecture", async () => {
    const r = await runConversation({ message: "Interroge-moi sur mon projet RAG", history: [], targetRole: null, audience: "student" }, deps);
    expect(r.kind).toBe("mentor_interview");
    expect(r.answer.title).toBe("Simulation d'entretien · question 1");
    expect(r.answer.summary).toMatch(/^Pourquoi cette architecture/);
    expect(r.answer.summary).toContain("Stage PFE IA & Agentic AI (LLMs & RAG)");
    expect(r.suggestions[0].message).toBe("stop");
  });
  it("réponse évaluée (solide / manque / exemple niveau ingénieur), puis question suivante", async () => {
    const history: ChatMessage[] = [{ role: "user", content: "Interroge-moi sur mon projet RAG" }, { role: "assistant", content: "Simulation d'entretien · question 1\nPourquoi cette architecture..." }];
    const r = await runConversation({ message: "J'ai choisi pgvector plutôt que Pinecone parce que tout reste dans PostgreSQL.", history, targetRole: null, audience: "student" }, deps);
    expect(r.answer.title).toBe("Simulation d'entretien · question 2");
    expect(r.answer.body).toMatch(/### Évaluation[\s\S]*✓ justifie un choix[\s\S]*✗ Manque : un chiffre ou une métrique/);
    expect(r.answer.body).toContain("### Réponse niveau ingénieur (exemple)");
    expect(r.answer.summary).toMatch(/^D'où viennent tes données/);
  });
  it("« stop » termine l'entretien", async () => {
    const r = await runConversation({ message: "stop", history: [{ role: "assistant", content: "Simulation d'entretien · question 2" }], targetRole: null, audience: "student" }, deps);
    expect(r.kind).toBe("interview_end");
  });
  it("mode LLM : la question suivante est extraite pour la mémoire", async () => {
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "### Évaluation\n- ✓ bon\n\nQuestion suivante : Comment mesures-tu les hallucinations ?" } }] }) })) as unknown as typeof fetch;
    const r = await mentorReply({ kind: "interview", message: "Interroge-moi", history: [], lang: "fr", facts: facts as MentorFacts }, { env: { GROQ_API_KEY: "g" }, fetch: f });
    expect(r.answer.summary).toBe("Comment mesures-tu les hallucinations ?");
  });
});
