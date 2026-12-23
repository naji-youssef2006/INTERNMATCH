/** Coach PFE : fréquences et tendances réelles, matching personnalisé, plan d'action, non-hallucination. */
import { describe, expect, it } from "vitest";
import { isMarketQuestion, isOfferQuestion, marketStats, marketStatsAnswer, offerSearchAnswer, parseOfferQuery, searchOffers } from "@/lib/agent/offer-search";
import { runConversation } from "@/lib/agent/conversation";
import type { RecommendedOffer } from "@/lib/recommendations";
import { scoreCandidate } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules } from "@/lib/scoring/types";

const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-06-01T00:00:00Z") };
const me: Candidate = { projects: [{ id: "p", name: "API", skills: ["Python", "Docker"].map((s) => ({ skill_id: `custom:${s}`, evidence: "proven" as const })), tasks: [], publicRepo: true, pushedAt: cfg.now.toISOString(), commits: 20, isTeam: false, roleText: null }], certifications: [], experiences: [] };
const rules = (req: string[], opt: string[]): OfferRules => ({
  labels: Object.fromEntries([...req, ...opt].map((t) => [`custom:${t}`, t])),
  weights: { projects: 100, certifications: 0, experiences: 0 },
  projects: { requiredTools: req.map((t) => ({ skill_id: `custom:${t}`, points: 3 })), desiredTools: opt.map((t) => ({ skill_id: `custom:${t}`, points: 1 })), tasks: [], reliability: [] },
  certifications: { categories: [], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
  experiences: { duration: { over24: 5, from12to24: 3, under12: 1 }, missions: [], positionTypes: [], sectors: [] },
});
let day = 30;
const offer = (id: string, title: string, company: string, city: string, domain: string, req: string[], opt: string[] = []): RecommendedOffer => {
  const r = rules(req, opt);
  return { id, title, company, city, domain, duration: 6, company_id: "c", logo_url: null, image_url: null, deadline_at: null, profile_mode: "standard", published_at: new Date(Date.UTC(2026, 4, day--)).toISOString(), rules: r, result: scoreCandidate(r, me, cfg) };
};
// Les 3 premières (plus récentes) demandent Kubernetes ; une seule des 3 plus anciennes.
const offers = [
  offer("d1", "Ingénieur DevOps", "Intelcia", "Casablanca", "devops_platform", ["Docker", "Kubernetes"], ["Terraform"]),
  offer("d2", "Stage DevSecOps", "NEXOTEK", "Casablanca", "devops_platform", ["Docker", "Kubernetes", "Jenkins"]),
  offer("c1", "Cloud NFV", "inwi", "Casablanca", "cloud", ["Linux"], ["Kubernetes"]),
  offer("a1", "AI Engineer", "Intelcia", "Casablanca", "ai_ml", ["Python", "LangChain"], ["Docker"]),
  offer("a2", "Data Scientist", "AXA GBS Maroc", "Rabat", "ai_ml", ["Python", "SQL"]),
  offer("d3", "DevOps Cloud AWS", "MAJJANE", "Rabat", "cloud", ["AWS", "Terraform"], ["Kubernetes"]),
];
const ref = { cities: ["Casablanca", "Rabat", "Benguerir", "Autre"], skills: ["Docker", "Kubernetes", "Terraform", "Jenkins", "Linux", "Python", "LangChain", "SQL", "AWS", "Rust"].map((l) => ({ skill_id: `custom:${l}`, label: l, aliases: [] })), companies: ["Intelcia", "NEXOTEK", "inwi", "AXA GBS Maroc", "MAJJANE"] };

describe("questions de marché", () => {
  it("tendance / fréquence ≠ demande d'écart personnel", () => {
    expect(isMarketQuestion("Est-ce que Kubernetes est de plus en plus demandé ?")).toBe(true);
    expect(isMarketQuestion("Quelles compétences reviennent le plus dans les offres Data/IA ?")).toBe(true);
    expect(isMarketQuestion("Qu'est-ce qui me manque pour les offres DevOps ?")).toBe(false);
    expect(isOfferQuestion("Qu'est-ce qui me manque pour les offres DevOps ?")).toBe(true);
  });
  it("Kubernetes : fréquence exacte, indispensable vs souhaitable, tendance récente vs ancienne", () => {
    const s = marketStats(offers, "Est-ce que Kubernetes est de plus en plus demandé ?", ref);
    expect(s.total).toBe(6);
    expect(s.focus[0]).toMatchObject({ label: "Kubernetes", required: 2, desired: 2, trend: { recent: 3, previous: 1, recentN: 3, previousN: 3 } });
    const a = marketStatsAnswer(s, "fr");
    expect(a.summary).toBe("Kubernetes apparaît dans 4 des 6 offre(s) publiée(s), dont 2 en indispensable.");
    expect(a.sections[0].bullets[0]).toMatch(/indispensable 2, souhaitable 2.*3\/3 vs 1\/3 avant : plus fréquent/);
  });
  it("périmètre DevOps : top outils et répartition limités aux offres du domaine", () => {
    const s = marketStats(offers, "Quelles compétences reviennent le plus dans les offres DevOps ?", ref);
    expect(s.total).toBe(2);
    expect(s.tools.slice(0, 2).map((t) => [t.label, t.required])).toEqual([["Docker", 2], ["Kubernetes", 2]]);
    expect(s.cities).toEqual([["Casablanca", 2]]);
  });
  it("outil absent de la base : dit clairement, aucun chiffre inventé", () => {
    const a = marketStatsAnswer(marketStats(offers, "Est-ce que Rust est demandé ?", ref), "fr");
    expect(a.sections[0].bullets[0]).toMatch(/^Rust : demandé dans aucune offre/);
  });
});

describe("coaching : matching, écart et plan d'action", () => {
  const r = searchOffers(offers, parseOfferQuery("Qu'est-ce qui me manque pour les offres DevOps à Casablanca ?", ref));
  it("meilleurs matchs réels, écarts exacts", () => {
    expect(r.offers.map((o) => o.id)).toEqual(["d1", "d2"]);
    expect(r.offers[0].gap).toEqual({ missingRequired: ["Kubernetes"], missingOptional: ["Terraform"], matched: ["Docker"] });
  });
  it("plan : priorités par fréquence réelle, mini-projet, angle CV", () => {
    expect(r.plan).toEqual({ learnFirst: [{ label: "Kubernetes", offers: 2 }, { label: "Jenkins", offers: 1 }], bonus: [{ label: "Terraform", offers: 1 }], strengths: ["Docker"] });
    const plan = offerSearchAnswer(r, "fr").sections.at(-1)!;
    expect(plan.heading).toBe("Plan d'action");
    expect(plan.bullets[0]).toBe("À apprendre en priorité : Kubernetes (indispensable dans 2/2), Jenkins (indispensable dans 1/2)");
    expect(plan.bullets.join(" ")).toMatch(/Mini-projet.*Kubernetes \+ Jenkins.*GitHub public/);
    expect(plan.bullets.at(-1)).toMatch(/« Ingénieur DevOps » \(Intelcia\) : mets en avant Docker/);
  });
  it("non-hallucination : toute offre et tout outil cités existent dans la base", () => {
    const a = offerSearchAnswer(searchOffers(offers, parseOfferQuery("Compare les offres IA à Casablanca et Rabat", ref)), "en");
    const known = new Set(offers.flatMap((o) => [o.title, ...Object.values(o.rules.labels ?? {})]));
    const cited = a.sections.flatMap((s) => [s.heading, ...s.bullets]).join(" ");
    for (const w of ["Kafka", "Spark", "Kubernetes Engineer", "Tanger"]) expect(cited).not.toContain(w);
    expect([...known].some((k) => cited.includes(k))).toBe(true);
    expect(a.sections[0].heading).toBe("Comparison");
  });
  it("conversation : question de marché => réponse chiffrée locale", async () => {
    const res = await runConversation({ message: "Est-ce que Kubernetes est de plus en plus demandé ?", history: [], targetRole: null, audience: "student" }, {
      makeTools: () => { throw new Error("non utilisé"); }, simHref: () => null,
      marketStats: async (m) => marketStats(offers, m, ref),
    });
    expect(res.kind).toBe("market_stats");
    expect(res.tools.map((t) => t.label)).toContain("Offres du marché");
  });
});
