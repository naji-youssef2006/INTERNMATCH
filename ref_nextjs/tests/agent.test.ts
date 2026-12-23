import { describe, expect, it } from "vitest";
import { composeAnswer, detectIntents, leverCandidates, runAgent, MAX_SIMULATIONS } from "@/lib/agent/orchestrator";
import { QUICK_QUESTIONS } from "@/lib/agent/quick";
import { freeLlmFromEnv, isFaithful, rephraseSummary, type FreeLlm } from "@/lib/agent/rephrase";
import type { AgentTools, ProfileSummary, SimulationToolResult, TopOffer, TrendsToolResult, TrendLever } from "@/lib/agent/tools";
import type { Hypothesis } from "@/lib/whatif";
import { runConversation, type ChatMessage } from "@/lib/agent/conversation";
import { conversationLang, detectLang } from "@/lib/agent/lang";
import { matchKnowledge } from "@/lib/agent/knowledge";
import { pageGuide } from "@/lib/agent/guides";
import type { RoleRecommendations } from "@/lib/roles";
import type { RoleId } from "@/lib/roles-catalog";
import type { CompanyTools } from "@/lib/agent/company";

const profile: ProfileSummary = {
  skills: [{ skill_id: "python", label: "Python", proofTier: 1 }], projects: [{ name: "API", proofTier: 1, skills: 1 }],
  certifications: [], experiences: 1, experienceMonths: 3,
  applications: [{ id: "app-1", offerId: "o1", title: "Data Engineer", status: "rejected" }],
};
const trend = (key: string, status: TrendLever["status"], has: boolean): TrendLever => ({
  kind: "skill", key, label: key.toUpperCase(), offers: 4, currentShare: 0.5, recentShare: 0.75, previousShare: 0.25, deltaPts: 50, growth: 3,
  avgWeight: 20, status, explanation: `Demandé dans 75 % des offres récentes contre 25 % auparavant.`,
  coverage: { has, proofTier: has ? 1 : null, text: has ? "Acquis (preuve niveau 1)" : "Levier manquant" },
  hypothesis: { certIds: [], projects: [{ name: `Projet ${key}`, skills: [key], tasks: [], github: true, proofTier: 1 }] },
});
const trends: TrendsToolResult = {
  radar: { totalOffers: 8, recentOffers: 4, previousOffers: 4, history: true },
  rising: [trend("k8s", "En forte hausse", false), trend("python", "Priorité stable", true), trend("airflow", "Émergent", false)],
  stable: [], declining: [],
};
const offers: TopOffer[] = [{
  id: "o1", title: "Data Engineer", company: "OCP", total: 42, applicationId: "app-1",
  gained: [{ label: "Python", pts: 20 }], lost: [{ key: "sql", criterion: "required_tool", label: "SQL", pts: 18 }, { key: "cloud", criterion: "certification", label: "Certifications de l'offre", pts: 12 }],
}];
const GAINS: Record<string, number> = { k8s: 9.5, airflow: 4, sql: 12.25 };

function fakeTools(opts: { failTrends?: boolean } = {}) {
  const calls: string[] = [];
  const tools: AgentTools = {
    async getStudentProfileSummary() { calls.push("profile"); return profile; },
    async getMarketTrendsTool() { calls.push("trends"); if (opts.failTrends) throw new Error("x"); return trends; },
    async getTopMatchingOffersTool() { calls.push("offers"); return offers; },
    async runWhatIfSimulationTool(h: Hypothesis): Promise<SimulationToolResult> {
      calls.push("whatif");
      const delta = h.certIds.length + h.projects.reduce((s, p) => s + p.skills.reduce((x, k) => x + (GAINS[k] ?? 0), 0), 0);
      return { mode: "application", offerTitle: "Data Engineer", applicationId: "app-1", scoreBefore: 42, scoreAfter: 42 + delta, delta, rankBefore: 7, rankAfter: delta > 10 ? 3 : 5, cohortSize: 18, offersImproved: null };
    },
  };
  return { tools, calls };
}
const simHref = (h: Hypothesis, appId: string | null) => (appId ? `/student/applications/${appId}?sim=${encodeURIComponent(JSON.stringify(h))}#whatif` : null);
let clock = 0;
const now = () => (clock += 5);

describe("intentions", () => {
  it("les 4 questions rapides sont reconnues", () => {
    expect(QUICK_QUESTIONS.map((q) => detectIntents(q.label)[0])).toEqual(["trends", "best_lever", "plan_30", "weaknesses"]);
  });
  it("question libre, accents et casse ignorés ; repli par défaut", () => {
    expect(detectIntents("QUELLES COMPÉTENCES MONTENT sur le marché ?")).toContain("trends");
    expect(detectIntents("Je veux un planning sur 30 jours")).toContain("plan_30");
    expect(detectIntents("Bonjour")).toEqual(["best_lever", "trends"]);
  });
});

describe("orchestration et outils", () => {
  it("tendances : seuls les outils nécessaires, tracés avec durée", async () => {
    const { tools, calls } = fakeTools();
    const r = await runAgent(QUICK_QUESTIONS[0].label, tools, { simHref, now });
    expect(calls).toEqual(["profile", "trends"]);
    expect(r.tools.map((t) => t.label)).toEqual(["Profil vérifié", "Radar Tendances Marché"]);
    expect(r.tools.every((t) => t.ok && t.ms >= 0)).toBe(true);
    expect(r.answer.sections[0].bullets[0]).toMatch(/^K8S — En forte hausse\. Demandé dans 75 % .* Votre situation : Levier manquant\.$/);
    expect(r.answer.actions[0].href).toContain("/student/applications/app-1?sim=");
    expect(r.engine).toBe("local");
  });
  it("meilleur levier : simulations réelles, classement par gain, rang chiffré", async () => {
    const { tools, calls } = fakeTools();
    const r = await runAgent(QUICK_QUESTIONS[1].label, tools, { simHref, now });
    expect(calls.filter((c) => c === "whatif")).toHaveLength(3); // k8s, airflow (tendances) + SQL (point perdu) ; python déjà acquis
    expect(r.answer.summary).toBe("Votre meilleur levier : Prouver SQL (+12,3 pts sur « Data Engineer » · rang 7e → 3e sur 18).");
    expect(r.answer.sections[0].bullets[0]).toMatch(/^Prouver SQL : \+12,3 pts/);
    expect(r.tools.find((t) => t.id === "whatif")?.detail).toBe("3 simulation(s), aucune écriture");
  });
  it("plan 30 jours : 3 étapes chiffrées + gain cumulé simulé", async () => {
    const { tools } = fakeTools();
    const r = await runAgent(QUICK_QUESTIONS[2].label, tools, { simHref, now });
    const b = r.answer.sections[0].bullets;
    expect(b[0]).toMatch(/^Semaine 1 : Prouver SQL \(\+12,3 pts simulés\)/);
    expect(b[1]).toMatch(/^Semaines 2 et 3 : Prouver K8S/);
    expect(b[3]).toBe("Gain cumulé simulé des leviers des semaines 1 à 3 : +25,8 pts · rang 7e → 3e sur 18.");
  });
  it("points faibles : agrégés depuis les offres, croisés avec les tendances", async () => {
    const { tools, calls } = fakeTools();
    const r = await runAgent(QUICK_QUESTIONS[3].label, tools, { simHref, now });
    expect(calls).not.toContain("whatif");
    expect(r.answer.sections[0].bullets[0]).toBe("SQL : −18,0 pts au total sur 1 offre(s) parmi les plus compatibles.");
  });
  it("outil en échec : réponse quand même, échec tracé", async () => {
    const { tools } = fakeTools({ failTrends: true });
    const r = await runAgent(QUICK_QUESTIONS[0].label, tools, { simHref, now });
    expect(r.tools.find((t) => t.id === "trends")).toMatchObject({ ok: false, detail: "indisponible" });
    expect(r.answer.sections[0].bullets).toContain("Radar indisponible pour le moment.");
  });
  it("nombre de simulations borné", () => {
    const many: TrendsToolResult = { ...trends, rising: Array.from({ length: 12 }, (_, i) => trend(`t${i}`, "Émergent", false)) };
    expect(leverCandidates(many, offers).length).toBeGreaterThan(MAX_SIMULATIONS);
  });
  it("sans candidature : invitation à postuler, aucune action de simulation", () => {
    const a = composeAnswer({ intents: ["trends"], profile: { ...profile, applications: [] }, trends, offers: null, levers: [], combo: null, simHref });
    expect(a.actions).toEqual([]);
    expect(a.sections.at(-1)?.bullets[0]).toMatch(/Postulez à une offre/);
  });
  it("aucune donnée personnelle dans la réponse (le profil ne contient ni nom ni email)", async () => {
    const { tools } = fakeTools();
    const r = await runAgent("Analyse tout", tools, { simHref, now });
    expect(Object.keys(profile)).not.toContain("full_name");
    expect(JSON.stringify(r)).not.toMatch(/@|full_name/);
  });
});

describe("reformulation gratuite encadrée", () => {
  const text = "Votre meilleur levier : Prouver SQL (+12,3 pts · rang 7e → 3e sur 18).";
  const llm = (reply: string | Error, delay = 0): FreeLlm => ({
    engine: "ollama",
    client: { name: "fake", completeJson: async () => { await new Promise((r) => setTimeout(r, delay)); if (reply instanceof Error) throw reply; return reply; } },
  });
  it("aucune configuration : moteur local", async () => {
    expect(freeLlmFromEnv({})).toBeNull();
    expect(freeLlmFromEnv({ OLLAMA_BASE_URL: "http://localhost:11434" })?.engine).toBe("ollama");
    expect(freeLlmFromEnv({ GEMINI_API_KEY: "k" })?.engine).toBe("gemini");
    expect(freeLlmFromEnv({ GEMINI_API_KEY: "k", AGENT_LLM: "off" })).toBeNull();
    expect(await rephraseSummary(text, null)).toEqual({ text, engine: "local" });
  });
  it("accepté seulement si tous les chiffres sont conservés", async () => {
    const good = '{"texte": "Le levier le plus rentable : prouver SQL, soit +12,3 pts, et passer du rang 7e au 3e sur 18."}';
    expect((await rephraseSummary(text, llm(good))).engine).toBe("ollama");
    const changed = '{"texte": "Prouvez SQL pour gagner +15 pts et passer 1er."}';
    expect(await rephraseSummary(text, llm(changed))).toEqual({ text, engine: "local" });
    expect(isFaithful(text, "")).toBe(false);
  });
  it("erreur, JSON invalide ou délai dépassé : repli silencieux", async () => {
    expect((await rephraseSummary(text, llm(new Error("down")))).engine).toBe("local");
    expect((await rephraseSummary(text, llm("pas du json"))).engine).toBe("local");
    expect((await rephraseSummary(text, llm('{"texte": "x 12,3 7 3 18"}', 200), 20)).engine).toBe("local");
  });
});

/* ------------------------------ Phase 14 : conversation bilingue multi-tours ------------------------------ */

const roleReco = (role: RoleId): RoleRecommendations => ({
  role, mode: "exact", matched: 2, totalOffers: 2, radarHistory: false, offers: [],
  keySkills: [
    { skill_id: "custom:python", label: "Python", offers: 2, share: 1, requiredIn: 2, weight: 60, coverage: { has: true, proofTier: 1, text: "Acquis (preuve niveau 1)" } },
    { skill_id: "custom:sql", label: "SQL", offers: 1, share: 0.5, requiredIn: 1, weight: 30, coverage: { has: false, proofTier: null, text: "Levier manquant" } },
  ],
  certifications: [{ kind: "certification", id: "cert:dp-900", cert: { cert_id: "dp-900", name: "Azure Data Fundamentals", issuer_id: "ms", issuer: "Microsoft", category_id: "data", default_tier: 1, level: "fondamental" },
    demand: { category_id: "data", offers: 2, share: 1, weight: 40 }, avgGain: 12, maxGain: 20, offersImproved: 2, effort: "faible", priority: 1, why: [], hypothesis: { certIds: ["dp-900"], projects: [] } }],
  projects: [{ kind: "project", id: `role:${role}`, domain: "data", title: "Pipeline de données et modèle en production", scope: "Ingestion…", deliverables: ["Dépôt GitHub public avec README"],
    skills: [{ skill_id: "custom:sql", label: "SQL" }], tasks: [], avgGain: 9.5, maxGain: 15, offersImproved: 2, effort: "moyen", priority: 1, why: [],
    hypothesis: { certIds: [], projects: [{ name: "Pipeline", skills: ["custom:sql"], tasks: [], github: true, proofTier: 1 }] } }],
  trends: [], roadmap: [{ fr: "SQL avancé et Python.", en: "Advanced SQL and Python." }],
});

function convTools() {
  const roles: (RoleId | null)[] = [];
  const counts = { reco: 0 };
  const makeTools = (role: RoleId | null) => {
    roles.push(role);
    const { tools } = fakeTools();
    return { ...tools, role, getRoleRecommendationsTool: role ? async () => { counts.reco++; return roleReco(role); } : undefined };
  };
  return { makeTools, roles, counts };
}
const say = (message: string, history: ChatMessage[] = [], targetRole: RoleId | null = null, deps = convTools()) =>
  runConversation({ message, history, targetRole, audience: "student", pathname: "/student/recommendations" }, { makeTools: deps.makeTools, simHref, now });

describe("langue", () => {
  it.each([["hi", "en"], ["hello", "en"], ["how are you", "en"], ["what certifs for devops", "en"], ["bonjour", "fr"], ["salut", "fr"], ["ça va ?", "fr"], ["Quelles certifications pour la data ?", "fr"]])("« %s » -> %s", (t, l) => {
    expect(detectLang(t)).toBe(l);
  });
  it("message neutre (« DevOps ») : langue de la conversation", () => {
    expect(detectLang("DevOps", "en")).toBe("en");
    expect(conversationLang([{ role: "user", content: "hello there" }, { role: "assistant", content: "..." }])).toBe("en");
    expect(conversationLang([])).toBeNull();
  });
});

describe("salutations et petite conversation", () => {
  it("« hi » : réponse chaleureuse en anglais, demande du poste, boutons de postes", async () => {
    const r = await say("hi");
    expect(r).toMatchObject({ lang: "en", kind: "greeting", targetRole: null });
    expect(r.answer.summary).toBe("Hi! How are you doing? Which PFE position or tech domain would you like recommendations for today (e.g., Full-Stack, Data/AI, DevOps, Cybersecurity)?");
    expect(r.suggestions.map((s) => s.label)).toEqual(["Full-Stack / Web", "Data & AI", "Cloud / DevOps", "Cybersecurity", "Mobile", "Software / Backend"]);
    expect(r.tools).toEqual([]);
  });
  it("« bonjour » : réponse en français", async () => {
    const r = await say("bonjour");
    expect(r.lang).toBe("fr");
    expect(r.answer.summary).toBe("Bonjour ! Comment ça va ? Pour quel poste ou domaine PFE souhaites-tu des recommandations aujourd'hui ?");
  });
  it("« ça va » : petite conversation, puis relance sur le poste", async () => {
    const r = await say("ça va ?");
    expect(r).toMatchObject({ lang: "fr", kind: "smalltalk" });
    expect(r.answer.summary).toMatch(/^Ça va très bien, merci de demander ! Et toi \?/);
  });
  it("salutation avec poste déjà choisi : propose de continuer", async () => {
    const r = await say("hello", [], "data_ai");
    expect(r.answer.summary).toMatch(/continue with Data & AI/);
    expect(r.suggestions[0].label).toMatch(/Certifications for Data & AI/);
  });
  it("merci, au revoir, qui es-tu : jamais bloqué", async () => {
    expect((await say("merci beaucoup")).kind).toBe("thanks");
    expect((await say("bye")).lang).toBe("en");
    expect((await say("qui es-tu ?")).answer.sections[0].bullets.length).toBeGreaterThan(2);
  });
});

describe("mémoire multi-tours et poste cible", () => {
  it("tour 1 « hi » -> tour 2 « Data Engineer » : poste détecté, recommandations filtrées, réponse en anglais", async () => {
    const deps = convTools();
    const t1 = await say("hi", [], null, deps);
    const history: ChatMessage[] = [{ role: "user", content: "hi" }, { role: "assistant", content: t1.answer.summary }];
    const t2 = await say("Data Engineer", history, null, deps);
    expect(t2).toMatchObject({ lang: "en", kind: "role", targetRole: "data_ai", roleChanged: true });
    expect(deps.roles).toContain("data_ai");
    expect(deps.counts.reco).toBe(1);
    expect(t2.answer.title).toBe("Targeted recommendations: Data & AI");
    expect(t2.answer.sections.map((s) => s.heading)).toEqual(expect.arrayContaining(["Key skills for Data & AI", "Most profitable certifications", "Concrete project ideas"]));
    expect(t2.answer.sections.find((s) => s.heading === "Most profitable certifications")!.bullets[0]).toMatch(/^Azure Data Fundamentals \(Microsoft\): \+12\.0 pts on average/);
    expect(t2.answer.actions.length).toBeGreaterThan(0);
    expect(t2.tools.map((t) => t.id)).toEqual(expect.arrayContaining(["role", "profile", "whatif"]));
  });
  it("réponse courte en français après la question du coach (« je veux un stage en IA »)", async () => {
    const history: ChatMessage[] = [{ role: "user", content: "bonjour" }, { role: "assistant", content: "Bonjour ! Comment ça va ? Pour quel poste ou domaine PFE souhaites-tu des recommandations aujourd'hui ?" }];
    const r = await say("je veux un stage en IA", history);
    expect(r).toMatchObject({ lang: "fr", targetRole: "data_ai", kind: "role" });
    expect(r.answer.summary).toMatch(/^C'est noté, poste visé : Data & IA\./);
  });
  it("poste inconnu juste après la question : on redemande avec les boutons", async () => {
    const history: ChatMessage[] = [{ role: "assistant", content: "Which PFE position or tech domain would you like recommendations for today?" }];
    const r = await say("astronaut", history);
    expect(r.kind).toBe("role_unknown");
    expect(r.suggestions).toHaveLength(6);
  });
  it("question ciblée avec poste actif : certifications en premier ; changer de poste réinitialise", async () => {
    const r = await say("Quelles certifications me conseilles-tu ?", [], "data_ai");
    expect(r.kind).toBe("role");
    expect(r.answer.sections[0].heading).toBe("Certifications les plus rentables");
    const reset = await say("Je veux changer de poste", [], "data_ai");
    expect(reset).toMatchObject({ kind: "role_reset", targetRole: null, roleChanged: true });
  });
  it("certification sans poste : on demande d'abord le poste", async () => {
    const r = await say("quelle certification passer ?");
    expect(r.kind).toBe("ask_role");
    expect(r.suggestions).toHaveLength(6);
  });
  it("analyse chiffrée en anglais, filtrée sur le poste actif", async () => {
    const deps = convTools();
    const r = await say("what is my best lever?", [], "cloud_devops", deps);
    expect(r).toMatchObject({ lang: "en", kind: "analysis" });
    expect(r.answer.title).toBe("Your best lever to climb the ranking · Cloud / DevOps");
    expect(r.answer.summary).toMatch(/^Your best lever: Prove SQL \(\+12\.3 pts on “Data Engineer” · rank 7 → 3 of 18\)\.$/);
    expect(deps.roles).toEqual(["cloud_devops"]);
  });
});

describe("connaissances générales et guide de page", () => {
  it("fonctionnement, score, GitHub, entretien (FR / EN)", async () => {
    expect((await say("comment est calculé le score ?")).answer.title).toBe("Comment le score est calculé");
    expect((await say("how does the platform work?")).answer.title).toBe("How PFE-MATCH works");
    expect((await say("tips for my github readme")).answer.sections[0].bullets.join(" ")).toMatch(/README/);
    expect(matchKnowledge("comment préparer un entretien", "student")?.id).toBe("interview");
    expect(matchKnowledge("comment améliorer mon profil", "student")?.id).toBe("improve_profile");
  });
  it("« comment améliorer mon profil » : conseils, pas un simple résumé", async () => {
    expect((await say("comment améliorer mon profil ?")).kind).toBe("knowledge");
  });
  it("que faire sur cette page ?", async () => {
    const r = await say("que dois-je faire sur cette page ?");
    expect(r.kind).toBe("guide");
    expect(r.answer.sections[0].bullets[0]).toMatch(/^1\. Choisissez votre poste PFE/);
    expect(pageGuide("/company/offers/x/candidates", "en")?.title).toBe("Candidate ranking");
  });
  it("message incompris : aide utile, jamais de blocage", async () => {
    const r = await say("zzzz qwerty");
    expect(r.kind).toBe("fallback");
    expect(r.answer.summary.length).toBeGreaterThan(20);
    expect(r.suggestions.length).toBeGreaterThan(0);
  });
});

describe("assistant RH et visiteur", () => {
  const company: CompanyTools = {
    async getMyOffersTool() { return [{ id: "o1", title: "Data Engineer", status: "published", deadline: null, profileMode: "standard", applicants: 12, accepted: 2, avgScore: 54.2, topScore: 88, avgTrust: 61, weights: { projects: 45, certifications: 35, experiences: 20 } }]; },
    async getOfferHealthTool() { return { offerId: "o1", title: "Data Engineer", insights: ["Critère peu discriminant : Python."], alignment: 40, missingRising: [{ label: "Kubernetes", status: "En forte hausse", explanation: "Demandé…", explanationEn: "Rising fast · Requested…" }], declining: [], sample: 12 }; },
  };
  const rh = (message: string) => runConversation({ message, history: [], targetRole: null, audience: "company" }, { companyTools: company, simHref, now });
  it("bilan des offres (agrégats seulement)", async () => {
    const r = await rh("Fais le bilan de mes offres");
    expect(r.kind).toBe("company_status");
    expect(r.answer.sections[0].bullets[0]).toBe("Data Engineer (publiée, sans date limite) : 12 candidature(s), 2 admis, score moyen 54,2, meilleur 88,0, preuve moyenne 61 %.");
  });
  it("améliorer une offre : tendances du marché et suggestions", async () => {
    const r = await rh("How can I improve my offer?");
    expect(r.lang).toBe("en");
    expect(r.answer.sections[1].bullets).toEqual(expect.arrayContaining(["Alignment with market trends: 40%.", "Rising but absent from your criteria: Kubernetes — Rising fast · Requested…"]));
  });
  it("questions pratiques RH et visiteur", async () => {
    expect((await rh("comment régler les pondérations ?")).answer.title).toBe("Bien régler les pondérations");
    expect((await rh("comment sélectionner les candidats équitablement ?")).answer.title).toBe("Équité du recrutement");
    const guest = await runConversation({ message: "hello", history: [], targetRole: null, audience: "guest" }, { simHref, now });
    expect(guest.answer.summary).toMatch(/^Hello! I'm the PFE-MATCH assistant/);
  });
});
/* ============================ RAG + Groq, visibilité des offres, simulation marché ============================ */
import { vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { retrieveRagContext, parseScenario, skillsInMessage, type RagContext, type RagDeps } from "@/lib/agent/rag-retriever";
import { generateWithGroq, groqConfigured, groqStrictRag, isInternalHref, resetGroqModelCache, systemPrompt, ungroundedNumbers, GROQ_URL } from "@/lib/agent/groq-client";
import { loadOfferContexts, type OfferContexts } from "@/lib/recommendations";
import { simulateMarket, competitiveTier } from "@/lib/market-sim";
import { scoreCandidate } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules } from "@/lib/scoring/types";
import type { MarketOffer } from "@/lib/market";
import type { CompanyOfferSummary } from "@/lib/agent/company";

const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-06-01T00:00:00Z") };
const emptyCandidate: Candidate = { projects: [], certifications: [], experiences: [] };
const mkRules = (tools: string[]): OfferRules => ({
  labels: Object.fromEntries(tools.map((t) => [t, t.toUpperCase()])),
  weights: { projects: 60, certifications: 0, experiences: 40 },
  projects: { requiredTools: tools.map((skill_id) => ({ skill_id, points: 3 })), desiredTools: [], tasks: [], reliability: [] },
  certifications: { categories: [], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
  experiences: { duration: { over24: 5, from12to24: 3, under12: 1 }, missions: [], positionTypes: [], sectors: [] },
});
const simOffers = [
  { id: "o1", title: "Data Engineer", company: "OCP", rules: mkRules(["python", "k8s"]) },
  { id: "B", title: "Dev Java", company: "CGI", rules: mkRules(["java"]) },
  { id: "C", title: "DevOps", company: "Inwi", rules: mkRules(["k8s", "docker"]) },
];
const contexts = (): OfferContexts => ({
  candidate: emptyCandidate, cfg, unscored: [],
  offers: simOffers.map((o) => ({ ...o, city: null, domain: "data", company_id: "c1", logo_url: null, image_url: null, deadline_at: null, profile_mode: "standard",
    published_at: null, duration: null, result: scoreCandidate(o.rules, emptyCandidate, cfg) })),
});
const k8sProject = { certIds: [], projects: [{ name: "K8s", skills: ["k8s"], tasks: [], github: true, proofTier: 1 as const }] };

describe("simulation « Et si... ? » sur tout le marché", () => {
  const r = simulateMarket(simOffers, emptyCandidate, cfg, k8sProject, []);
  it("avant/après exacts sur chaque offre, recalculés par scoreCandidate", () => {
    expect(r.totalOffers).toBe(3);
    for (const o of r.offers) {
      const rules = simOffers.find((x) => x.id === o.id)!.rules;
      expect(o.before).toBeCloseTo(scoreCandidate(rules, emptyCandidate, cfg).total, 9);
      expect(o.delta).toBeCloseTo(o.after - o.before, 9);
    }
    expect(r.offers.find((o) => o.id === "B")!.delta).toBe(0);
  });
  it("gain moyen, gain maximal, offres gagnantes et paliers franchis", () => {
    const deltas = r.offers.map((o) => o.delta);
    expect(r.offersImproved).toBe(2);
    expect(r.maxGain).toBeCloseTo(Math.max(...deltas), 9);
    expect(r.avgGain).toBeCloseTo(deltas.reduce((s, d) => s + d, 0) / 3, 9);
    expect(r.tierUps).toBe(r.offers.filter((o) => competitiveTier(o.after) > competitiveTier(o.before)).length);
    expect(r.best?.delta).toBeCloseTo(r.maxGain, 9);
    expect(r.offers[0].delta).toBeGreaterThanOrEqual(r.offers[1].delta);
  });
  it("critères exacts qui expliquent la hausse (somme = gain, stratégie standard)", () => {
    for (const o of r.offers.filter((x) => x.delta > 0)) {
      expect(o.criteria.map((c) => c.label)).toContain("K8S");
      expect(o.criteria.reduce((s, c) => s + c.gain, 0) + o.strategyDelta).toBeCloseTo(o.delta, 9);
    }
  });
  it("déterministe et sans effet de bord sur le candidat", () => {
    const again = simulateMarket(simOffers, emptyCandidate, cfg, k8sProject, []);
    expect(again).toEqual(r);
    expect(emptyCandidate.projects).toHaveLength(0);
  });
  it("palier de compétitivité : < 40, 40 à 69, ≥ 70", () => {
    expect([competitiveTier(39.9), competitiveTier(40), competitiveTier(69.9), competitiveTier(70)]).toEqual([0, 1, 1, 2]);
  });
});

/** Faux client Supabase en mémoire : filtres eq/in appliqués, autres méthodes ignorées. */
function fakeDb(tables: Record<string, Record<string, unknown>[]>) {
  const query = (rows: Record<string, unknown>[]) => {
    let r = [...rows];
    const api: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "lte", "gte", "not", "is", "neq"]) api[m] = () => api;
    api.eq = (c: string, v: unknown) => { r = r.filter((x) => x[c] === v); return api; };
    api.in = (c: string, vs: unknown[]) => { r = r.filter((x) => vs.includes(x[c])); return api; };
    api.maybeSingle = () => Promise.resolve({ data: r[0] ?? null, error: null });
    api.single = () => Promise.resolve(r[0] ? { data: r[0], error: null } : { data: null, error: { message: "no rows" } });
    api.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: r, error: null, count: r.length }).then(res, rej);
    return api;
  };
  return { from: (t: string) => query(tables[t] ?? []) } as unknown as SupabaseClient;
}

describe("visibilité des offres publiées côté étudiant", () => {
  const offer = (id: string, status: string, published_at: string | null) => ({
    id, title: `Offre ${id}`, status, published_at, created_at: "2026-05-01T00:00:00Z", company_id: "c1", domain_category_id: "data",
    profile_mode: "standard", deadline_at: null, city: "Rabat", duration_months: 6, companies: { name: "OCP" },
  });
  const db = fakeDb({
    pfe_offers: [offer("o1", "published", "2026-05-20T00:00:00Z"), offer("o2", "published", null), offer("o3", "published", "2026-05-10T00:00:00Z"), offer("o4", "draft", null)],
    offer_weights: [
      { offer_id: "o1", w_projects: 100, w_certifications: 0, w_experiences: 0 },
      { offer_id: "o2", w_projects: 100, w_certifications: 0, w_experiences: 0 },
      { offer_id: "o3", w_projects: 50, w_certifications: 0, w_experiences: 0 }, // règles invalides
    ],
    offer_project_rules: ["o1", "o2", "o3"].map((offer_id) => ({ offer_id, criterion: "required_tool", skill_id: "custom:python", value: null, points: 3 })),
  });
  it("toute offre publiée est renvoyée : notée, ou listée sans score (jamais masquée) ; brouillon exclu", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = await loadOfferContexts(db, "student-1");
    expect(ctx.offers.map((o) => o.id).sort()).toEqual(["o1", "o2"]);
    expect(ctx.unscored.map((o) => o.id)).toEqual(["o3"]);
    expect(ctx.unscored[0].error).toMatch(/100/);
    expect(warn).toHaveBeenCalledWith("[offers] offre publiée non notée", expect.objectContaining({ offerId: "o3" }));
    expect([...ctx.offers, ...ctx.unscored].some((o) => o.id === "o4")).toBe(false);
    warn.mockRestore();
  });
  it("date de publication absente : repli sûr sur la date de création", async () => {
    const ctx = await loadOfferContexts(db, "student-1");
    expect(ctx.offers.find((o) => o.id === "o2")!.published_at).toBe("2026-05-01T00:00:00Z");
  });
});

describe("RAG : récupération du contexte (lecture seule, sans fuite)", () => {
  const studentDeps = (): RagDeps => ({ studentTools: fakeTools().tools, offerContexts: async () => contexts(), catalog: async () => [] });
  it("scénario : compétences reconnues dans le message, relance « aussi » et niveau de preuve implicite", () => {
    const vocab = new Map([["k8s", "Kubernetes"], ["custom:docker", "Docker"], ["java", "Java"]]);
    expect(skillsInMessage("et si j'ajoute kubernetes et docker ?", vocab).sort()).toEqual(["custom:docker", "k8s"]);
    expect(parseScenario("quelles certifs pour java ?", [], vocab)).toBeNull();
    const h = parseScenario("et si j'ajoute aussi Docker ?", [{ role: "user", content: "et si j'ajoute Kubernetes ?" }], vocab)!;
    expect(h.projects[0].skills.sort()).toEqual(["custom:docker", "k8s"]);
    expect(h.projects[0].proofTier).toBe(1);
    expect(parseScenario("what if I add Java with a video and architecture?", [], vocab)!.projects[0].proofTier).toBe(2);
  });
  it("étudiant : profil, offres, tendances ; simulation sur le seul poste postulé, sans moyenne ; aucun identifiant de candidature", async () => {
    const ctx = await retrieveRagContext({ profile: { id: "me", role: "student" }, audience: "student", message: "Et si j'ajoute K8S sur un projet GitHub ?", lang: "fr", deps: studentDeps() });
    expect(ctx.sources).toEqual(expect.arrayContaining(["profile", "market", "trends", "whatif"]));
    expect(ctx.student!.market!.topOffers[0]).toMatchObject({ title: "Data Engineer", score: 42, applied: true });
    const s = ctx.student!.scenario!;
    const ref = simulateMarket(simOffers.filter((o) => o.id === "o1"), emptyCandidate, cfg, k8sProject, []);
    expect(s).toMatchObject({ added: ["K8S"], appliedOffers: 1, offersImproved: 1 });
    expect(s.perOffer).toEqual([expect.objectContaining({ title: "Data Engineer", delta: Math.round(ref.offers[0].delta * 10) / 10 })]);
    expect(s).not.toHaveProperty("avgGain");
    expect(ctx.links.some((l) => l.href.startsWith("/student/simulator?sim="))).toBe(true);
    const json = JSON.stringify(ctx);
    expect(json).not.toContain("app-1"); // identifiant de candidature jamais transmis au LLM
    expect(json).not.toContain("\"me\""); // identifiant de session jamais transmis
  });
  it("sans candidature : aucune simulation, même avec un scénario", async () => {
    const t = fakeTools().tools;
    const ctx = await retrieveRagContext({ profile: { id: "me", role: "student" }, audience: "student", message: "Et si j'ajoute K8S ?", lang: "fr",
      deps: { ...studentDeps(), studentTools: { ...t, getStudentProfileSummary: async () => ({ ...(await t.getStudentProfileSummary()), applications: [] }) } } });
    expect(ctx.student!.scenario).toBeNull();
  });
  it("sans scénario : pas de simulation (aucun calcul inutile)", async () => {
    let loaded = 0;
    const ctx = await retrieveRagContext({ profile: { id: "me", role: "student" }, audience: "student", message: "Quelles sont mes meilleures offres ?", lang: "fr",
      deps: { ...studentDeps(), offerContexts: async () => { loaded++; return contexts(); } } });
    expect(loaded).toBe(0);
    expect(ctx.student!.scenario).toBeNull();
  });
  it("RH : ses offres, règles et distribution anonyme des scores ; aucun score individuel ni candidat", async () => {
    const summary = (id: string, status: string): CompanyOfferSummary => ({ id, title: `Offre ${id}`, status, deadline: null, profileMode: "standard", applicants: 4, accepted: 1, avgScore: 63.04, topScore: 90.1, avgTrust: 71.6, weights: { projects: 60, certifications: 20, experiences: 20 } });
    const market: MarketOffer[] = [1, 2, 3].map((d) => ({ id: `m${d}`, title: `M${d}`, domain: "data", profile_mode: "standard", publishedAt: new Date(Date.UTC(2026, 4, d * 5)).toISOString(), rules: mkRules(["python", d === 3 ? "k8s" : "java"]) }));
    const ctx = await retrieveRagContext({
      profile: { id: "rh", role: "company", companyId: "c1" }, audience: "company", message: "Comment améliorer mon offre ?", lang: "fr",
      deps: {
        companyTools: { getMyOffersTool: async () => [summary("d1", "draft"), summary("p1", "published")], getOfferHealthTool: async () => { throw new Error("non utilisé"); } },
        companyDetails: async (ids) => ids.map((offerId) => ({ offerId, requiredSkills: ["Python"], scores: [35.5, 55.25, 72.75, 90.1] })),
        marketOffers: async () => market,
      },
    });
    expect(ctx.sources).toEqual(expect.arrayContaining(["company", "trends"]));
    expect(ctx.company!.offers[0]).toMatchObject({ title: "Offre p1", status: "published", avgScore: 63, topScore: 90.1, avgProofPct: 72, requiredSkills: ["Python"], scoreDistribution: { under40: 1, from40to69: 1, atLeast70: 2 } });
    const json = JSON.stringify(ctx);
    expect(json).not.toContain("35.5");
    expect(json).not.toContain("55.25");
    expect(ctx.student).toBeUndefined();
    expect(ctx.links.map((l) => l.href)).toContain("/company/offers/p1/candidates");
  });
  it("visiteur : base de connaissances et guide uniquement, aucune donnée personnelle", async () => {
    const ctx = await retrieveRagContext({ profile: null, audience: "guest", message: "Comment est calculé le score ?", lang: "fr", pathname: "/" });
    expect(ctx.student).toBeUndefined();
    expect(ctx.company).toBeUndefined();
    expect(ctx.knowledge.length).toBe(1);
  });
});

const ragCtx = (over: Partial<RagContext> = {}): RagContext => ({
  audience: "student", lang: "fr", pathname: null, targetRole: null, sources: ["profile"], trace: [], knowledge: [], guide: null,
  links: [{ label: "Simulateur", href: "/student/simulator" }],
  student: { profile: null, market: { openOffers: 12, topOffers: [{ id: "o1", title: "Data Engineer", company: "OCP", score: 74.5, applied: false, missing: [{ label: "SQL", pts: 18.2 }] }] }, trends: null, role: null, scenario: null },
  ...over,
});
const groqBody = (content: unknown) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }] }) }) as unknown as Response;
const goodAnswer = {
  title: "Ton meilleur levier", summary: "Ton score sur Data Engineer est 74,5/100 ; SQL te fait perdre 18,2 pts.",
  sections: [{ heading: "À faire", bullets: ["Ajoute un projet SQL prouvé sur GitHub (niveau 1)."] }],
  actions: [{ label: "Simuler", href: "/student/simulator" }, { label: "Pirate", href: "https://evil.example" }, { label: "Inconnu", href: "/student/autre" }],
};
const ENV = { GROQ_API_KEY: "gsk_test" };
const ask = (fetchImpl: typeof fetch, env: Record<string, string | undefined> = ENV, timeoutMs?: number) =>
  generateWithGroq({ message: "Quel est mon meilleur levier ?", history: [], ragContext: ragCtx(), lang: "fr" }, { fetch: fetchImpl, env, timeoutMs });

describe("Groq : génération ancrée et repli", () => {
  it("clé absente ou vide : null immédiat, aucun appel réseau", async () => {
    const f = vi.fn();
    expect(groqConfigured({})).toBe(false);
    expect(await ask(f as unknown as typeof fetch, {})).toBeNull();
    expect(await ask(f as unknown as typeof fetch, { GROQ_API_KEY: "  " })).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
  it("requête conforme (modèle, température, JSON) et réponse validée ; liens externes ou inconnus retirés", async () => {
    resetGroqModelCache();
    const f = vi.fn(async () => groqBody(goodAnswer));
    const a = await ask(f as unknown as typeof fetch);
    expect(a).not.toBeNull();
    expect(a!.summary).toContain("74,5");
    expect(a!.actions).toEqual([{ label: "Simuler", href: "/student/simulator" }]);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(GROQ_URL);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer gsk_test");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ model: "llama-3.3-70b-versatile", temperature: 0.2, max_tokens: 900, response_format: { type: "json_object" } });
    expect(body.messages[0].role).toBe("system");
    expect(body.messages.at(-1).content).toContain("RAG_CONTEXT");
    expect(body.messages.at(-1).content).not.toContain("\"trace\"");
  });
  it("modèle configurable par GROQ_MODEL", async () => {
    const f = vi.fn(async () => groqBody(goodAnswer));
    await ask(f as unknown as typeof fetch, { ...ENV, GROQ_MODEL: "llama-3.1-8b-instant" });
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).model).toBe("llama-3.1-8b-instant");
  });
  it("modèle inaccessible (404) : un seul repli automatique sur le modèle de secours, mémorisé", async () => {
    resetGroqModelCache();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const models: string[] = [];
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      const b = JSON.parse(init.body as string);
      models.push(b.model);
      return b.model === "llama-3.3-70b-versatile" ? ({ ok: false, status: 404 } as Response) : groqBody(goodAnswer);
    });
    expect(await ask(f as unknown as typeof fetch)).not.toBeNull();
    expect(await ask(f as unknown as typeof fetch)).not.toBeNull();
    expect(models).toEqual(["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "openai/gpt-oss-120b"]);
    expect(JSON.parse((f.mock.calls[1] as unknown as [string, RequestInit])[1].body as string).reasoning_effort).toBe("low");
    warn.mockRestore();
    resetGroqModelCache();
  });
  it("chiffre inventé (absent du contexte) : réponse rejetée", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await ask(vi.fn(async () => groqBody({ ...goodAnswer, summary: "Ton score est 91,3/100." })) as unknown as typeof fetch)).toBeNull();
    warn.mockRestore();
  });
  it("erreur HTTP, JSON invalide, schéma non respecté, exception réseau : null", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await ask(vi.fn(async () => ({ ok: false, status: 429 }) as Response) as unknown as typeof fetch)).toBeNull();
    expect(await ask(vi.fn(async () => groqBody("pas du json")) as unknown as typeof fetch)).toBeNull();
    expect(await ask(vi.fn(async () => groqBody({ summary: "sans titre" })) as unknown as typeof fetch)).toBeNull();
    expect(await ask(vi.fn(async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch)).toBeNull();
    warn.mockRestore();
  });
  it("délai dépassé : requête annulée, null", async () => {
    const slow = ((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as unknown as typeof fetch;
    expect(await ask(slow, ENV, 20)).toBeNull();
  });
  it("garde-fous : liens internes et chiffres ancrés (arrondis tolérés)", () => {
    expect(isInternalHref("/student/offers?tab=role")).toBe(true);
    expect(isInternalHref("//evil.com")).toBe(false);
    expect(isInternalHref("javascript:alert(1)")).toBe(false);
    const a = { title: "t", summary: "Gain de +4,2 pts, score 74/100, 75 % des offres, 3 étapes", sections: [], actions: [] };
    expect(ungroundedNumbers(a, ['{"avgGain":4.23,"score":74.47,"share":0.75}'])).toEqual([]);
    expect(ungroundedNumbers({ ...a, summary: "score 88" }, ['{"score":74.47}'])).toEqual(["88"]);
  });
});

describe("conversation : RAG + Groq branché avec repli local", () => {
  const ragAnswer = { title: "Réponse RAG", summary: "Réponse ancrée.", sections: [{ heading: "Sources", bullets: ["Offres du marché"] }], actions: [] };
  const deps = (gen: ReturnType<typeof vi.fn>) => ({ makeTools: () => fakeTools().tools, simHref, now, generate: gen as never });
  it("salutations, petite conversation et choix de poste : réponse instantanée, aucun token consommé", async () => {
    const gen = vi.fn(async () => ({ answer: ragAnswer, trace: [], ms: 1 }));
    for (const m of ["hi", "bonjour", "ça va ?", "merci", "DevOps"]) {
      const r = await runConversation({ message: m, history: [], targetRole: null, audience: "student" }, deps(gen));
      expect(r.engine).toBe("local");
    }
    expect(gen).not.toHaveBeenCalled();
  });
  it("vraie question : contexte RAG + Groq, badges des sources consultées", async () => {
    const gen = vi.fn(async () => ({ answer: ragAnswer, trace: [{ source: "profile" as const, ms: 3, ok: true }, { source: "market" as const, ms: 4, ok: true }, { source: "whatif" as const, ms: 5, ok: true }], ms: 120 }));
    const r = await runConversation({ message: "Et si j'ajoute Docker, combien je gagne sur le marché ?", history: [], targetRole: "cloud_devops", audience: "student" }, deps(gen));
    expect(gen).toHaveBeenCalledWith(expect.objectContaining({ lang: "fr", targetRole: "cloud_devops", audience: "student" }));
    expect(r).toMatchObject({ engine: "groq", kind: "rag", answer: ragAnswer });
    expect(r.tools.map((t) => t.label)).toEqual(["Profil vérifié", "Offres du marché", "Simulateur Et si...?", "Groq RAG"]);
  });
  it("Groq indisponible (null) : repli automatique sur le moteur déterministe local", async () => {
    const gen = vi.fn(async () => null);
    const r = await runConversation({ message: "Quel est mon meilleur levier pour gagner des places ?", history: [], targetRole: null, audience: "student" }, deps(gen));
    expect(gen).toHaveBeenCalledTimes(1);
    expect(r.engine).toBe("local");
    expect(r.answer.sections.length).toBeGreaterThan(0);
  });
  it("question en anglais : langue transmise au générateur", async () => {
    const gen = vi.fn(async () => null);
    await runConversation({ message: "How can I boost my score on data offers?", history: [], targetRole: null, audience: "student" }, deps(gen));
    expect(gen).toHaveBeenCalledWith(expect.objectContaining({ lang: "en" }));
  });
});

describe("GROQ_STRICT_RAG : mode strict (défaut) ou ouvert", () => {
  const general = { title: "Docker", summary: "Docker 24 isole les applications ; le port 443 sert au HTTPS.", sections: [{ heading: "En bref", bullets: ["Utilise Python 3.12 pour tes scripts."] }], actions: [] };
  const sysOf = (f: ReturnType<typeof vi.fn>) => JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).messages[0].content as string;
  it("strict par défaut ; seul « false » ouvre le mode", () => {
    expect(groqStrictRag({})).toBe(true);
    expect(groqStrictRag({ GROQ_STRICT_RAG: "true" })).toBe(true);
    expect(groqStrictRag({ GROQ_STRICT_RAG: " False " })).toBe(false);
    expect(groqStrictRag({ GROQ_STRICT_RAG: "0" })).toBe(true);
    expect(groqStrictRag({ GROQ_STRICT_RAG: "false" })).toBe(false);
  });
  it("prompts : strict recentre sur PFE-MATCH ; ouvert autorise les connaissances générales, données plateforme toujours exclusives", () => {
    expect(systemPrompt("fr")).toContain("strict mode");
    expect(systemPrompt("fr")).toContain("focus on PFE-MATCH");
    const open = systemPrompt("fr", false);
    expect(open).toContain("open mode");
    expect(open).toContain("Answer ONLY from RAG_CONTEXT"); // questions sur la plateforme
    expect(open).toContain("from your own general knowledge"); // toute autre question
    expect(open).toMatch(/politics, history/);
    expect(open).toContain("Do NOT say the information is unavailable");
    expect(open).not.toContain("say so plainly");
    expect(open).not.toContain("focus on PFE-MATCH");
  });
  it("strict : nombres de connaissance générale rejetés ; ouvert : admis", async () => {
    resetGroqModelCache();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fs = vi.fn(async () => groqBody(general));
    expect(await ask(fs as unknown as typeof fetch)).toBeNull();
    expect(sysOf(fs)).toContain("strict mode");
    const fo = vi.fn(async () => groqBody(general));
    expect(await ask(fo as unknown as typeof fetch, { ...ENV, GROQ_STRICT_RAG: "false" })).not.toBeNull();
    expect(sysOf(fo)).toContain("open mode");
    const user = JSON.parse((fo.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).messages.at(-1).content as string;
    expect(user.startsWith("QUESTION:")).toBe(true); // question d'abord, contexte en simple référence
    expect(user).toContain("use it only for platform questions");
    warn.mockRestore();
  });
  it("ouvert : un score ou un gain de la plateforme inventé reste rejeté", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = vi.fn(async () => groqBody({ ...general, summary: "Ton score serait 91,3/100 et tu gagnerais +12 pts." }));
    expect(await ask(f as unknown as typeof fetch, { ...ENV, GROQ_STRICT_RAG: "false" })).toBeNull();
    expect(ungroundedNumbers({ ...general, summary: "score 88, gain de 7,5 pts" }, ['{"score":74.47}'], { platformOnly: true })).toEqual(["88", "7,5"]);
    warn.mockRestore();
  });
});