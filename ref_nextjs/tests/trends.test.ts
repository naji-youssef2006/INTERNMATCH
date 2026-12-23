import { describe, expect, it } from "vitest";
import {
  explainTrend, marketTrends, offerElements, offerVsTrends, trendCoverage, trendHypothesis, TREND_PARAMS, type MarketOffer,
} from "@/lib/market";
import type { Candidate, OfferRules } from "@/lib/scoring/types";
import { buildRoleRecommendations, detectRole, filterOffersForRole, roleRelevance } from "@/lib/roles";
import { DEFAULT_CONFIG } from "@/lib/scoring/types";

const rules = (tools: string[], certs: string[] = []): OfferRules => ({
  labels: Object.fromEntries(tools.map((t) => [t, t.toUpperCase()])),
  weights: { projects: 60, certifications: certs.length ? 40 : 0, experiences: certs.length ? 0 : 40 },
  projects: { requiredTools: tools.map((skill_id) => ({ skill_id, points: 3 })), desiredTools: [], tasks: [], reliability: [] },
  certifications: { categories: certs, tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
  experiences: { duration: { over24: 5, from12to24: 3, under12: 1 }, missions: [], positionTypes: [], sectors: [] },
});
const offer = (id: string, day: number, tools: string[], certs: string[] = []): MarketOffer =>
  ({ id, title: id, domain: "data", profile_mode: "standard", publishedAt: new Date(Date.UTC(2026, 10, day)).toISOString(), rules: rules(tools, certs) });

// 6 offres : 3 récentes (jours 20, 19, 18) et 3 plus anciennes (jours 3, 2, 1).
const market: MarketOffer[] = [
  offer("r1", 20, ["python", "k8s", "airflow"], ["cloud"]),
  offer("r2", 19, ["python", "k8s"], ["cloud"]),
  offer("r3", 18, ["python", "k8s"], ["cloud"]),
  offer("o1", 3, ["python", "k8s", "java"]),
  offer("o2", 2, ["python", "java"]),
  offer("o3", 1, ["python", "java"], ["cloud"]),
];
const find = (r: ReturnType<typeof marketTrends>, key: string) => r.items.find((t) => t.key === key)!;

describe("radar des tendances", () => {
  const r = marketTrends(market);
  it("fenêtre récente / ancienne et historique disponible", () => {
    expect(r).toMatchObject({ totalOffers: 6, recentOffers: 3, previousOffers: 3, history: true });
  });
  it("en forte hausse : présent dans toutes les offres récentes contre 1/3 auparavant", () => {
    const k = find(r, "k8s");
    expect(k.status).toBe("En forte hausse");
    expect(k.recentShare).toBe(1);
    expect(k.previousShare).toBeCloseTo(1 / 3, 12);
    expect(k.deltaPts).toBeCloseTo(66.67, 2);
    expect(k.growth).toBeCloseTo(3, 12);
  });
  it("émergent : absent des anciennes, pondéré par récence (offre la plus récente seule = 2 / 4,5)", () => {
    const a = find(r, "airflow");
    expect(a.status).toBe("Émergent");
    expect(a.recentShare).toBeCloseTo(2 / 4.5, 12);
    expect(a.growth).toBeNull();
    expect(a.avgWeight).toBeNull(); // 1 seule offre : poids confidentiel jamais publié
  });
  it("priorité stable et en baisse", () => {
    expect(find(r, "python")).toMatchObject({ status: "Priorité stable", deltaPts: 0, growth: 1 });
    expect(find(r, "java").status).toBe("En baisse");
    expect(find(r, "cloud").kind).toBe("certification");
  });
  it("poids moyen réel (points sur 100) à partir de 3 offres", () => {
    // python : 60 × 3/9 (r1, o1) ; 60 × 3/6 (r2, r3, o2, o3) => (20 + 30 × 4 + 20) / 6
    expect(find(r, "python").avgWeight).toBeCloseTo((20 + 30 * 4 + 20) / 6, 9);
  });
  it("tri : hausses d'abord, puis émergents, stables, baisses", () => {
    const ranks = r.items.map((t) => ["En forte hausse", "Émergent", "Priorité stable", "En baisse"].indexOf(t.status));
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    expect(r.items[0].status).toBe("En forte hausse");
  });
  it("déterministe : l'ordre d'entrée ne change rien", () => {
    expect(marketTrends([...market].reverse())).toEqual(r);
  });
});

describe("cas limites (repli déterministe)", () => {
  it("historique vide", () => {
    expect(marketTrends([])).toEqual({ totalOffers: 0, recentOffers: 0, previousOffers: 0, history: false, items: [] });
  });
  it("moins de 4 offres : pas de progression mesurée", () => {
    const r = marketTrends(market.slice(0, 3));
    expect(r.history).toBe(false);
    expect(r.items.every((t) => t.status === "Priorité stable" && t.deltaPts === 0 && t.growth === null)).toBe(true);
  });
  it("dates identiques ou absentes : aucune division par zéro, tout stable", () => {
    const same = market.map((o) => ({ ...o, publishedAt: "2026-11-01T00:00:00Z" }));
    const none = market.map((o) => ({ ...o, publishedAt: null }));
    for (const r of [marketTrends(same), marketTrends(none)]) {
      expect(r.history).toBe(false);
      expect(r.items.every((t) => Number.isFinite(t.recentShare) && Number.isFinite(t.currentShare) && t.status === "Priorité stable")).toBe(true);
    }
  });
  it("offre sans critère de projet : aucun élément de projet, pas de NaN", () => {
    const o = offer("x", 1, []);
    expect(offerElements(o)).toEqual([]);
    expect(TREND_PARAMS.minSampleForWeight).toBe(3);
  });
});

describe("traduction actionnable", () => {
  const r = marketTrends(market);
  it("signal chiffré expliqué", () => {
    expect(explainTrend(find(r, "k8s"), r)).toBe("Demandé dans 100 % des offres récentes contre 33 % auparavant (+67 points, ×3,0), avec un poids moyen de 25,0 % du score."); // (20 + 30 + 30 + 20) / 4
    expect(explainTrend(find(r, "airflow"), r)).toMatch(/^Nouveau : absent des offres plus anciennes/);
    expect(explainTrend(find(marketTrends(market.slice(0, 2)), "python"), { history: false, totalOffers: 2 })).toMatch(/historique insuffisant/);
  });
  const candidate: Candidate = {
    projects: [{ id: "p", name: "P", publicRepo: true, pushedAt: null, commits: 9, isTeam: false, roleText: null, proofTier: 1, skills: [{ skill_id: "python", evidence: "proven" }], tasks: [] },
      { id: "q", name: "Q", publicRepo: false, pushedAt: null, commits: 0, isTeam: false, roleText: null, proofTier: 4, skills: [{ skill_id: "java", evidence: "declared" }], tasks: [] }],
    certifications: [], experiences: [],
  };
  it("couverture : acquis avec niveau de preuve, à renforcer, ou levier manquant", () => {
    expect(trendCoverage(find(r, "python"), candidate)).toEqual({ has: true, proofTier: 1, text: "Acquis (preuve niveau 1)" });
    expect(trendCoverage(find(r, "java"), candidate).text).toMatch(/à renforcer/);
    expect(trendCoverage(find(r, "k8s"), candidate)).toMatchObject({ has: false, text: "Levier manquant" });
    expect(trendCoverage(find(r, "cloud"), candidate).has).toBe(false);
  });
  it("hypothèse « Et si... ? » pré-remplie", () => {
    expect(trendHypothesis(find(r, "k8s"), new Map())).toEqual({ certIds: [], projects: [{ name: "Projet K8S", skills: ["k8s"], tasks: [], github: true, proofTier: 1 }] });
    expect(trendHypothesis(find(r, "cloud"), new Map([["cloud", { cert_id: "aws-ccp" }]]))).toEqual({ certIds: ["aws-ccp"], projects: [] });
    expect(trendHypothesis(find(r, "cloud"), new Map())).toBeNull();
  });
  it("encart RH : alignement de l'offre sur les tendances", () => {
    const vs = offerVsTrends(offer("mine", 21, ["python", "java"]), r);
    expect(vs.missingRising.map((t) => t.key)).toEqual(expect.arrayContaining(["k8s", "airflow"]));
    expect(vs.declining.map((t) => t.key)).toEqual(["java"]);
    expect(vs.alignment).toBe(0);
  });
});

/* ------------------------------ Phase 14 : postes PFE ciblés ------------------------------ */

describe("détection du poste visé (FR / EN)", () => {
  it.each([
    ["Data Engineer", "data_ai"], ["je veux un stage en IA", "data_ai"], ["machine learning internship", "data_ai"],
    ["DevOps", "cloud_devops"], ["what certifs for devops", "cloud_devops"], ["Kubernetes et AWS", "cloud_devops"],
    ["backend", "backend"], ["développeur Java Spring", "backend"], ["Full-Stack / Web", "fullstack"], ["React et Node", "fullstack"],
    ["application mobile Flutter", "mobile"], ["react native", "mobile"], ["pentest et SOC", "cybersecurity"], ["cybersécurité", "cybersecurity"],
  ])("« %s » -> %s", (text, role) => expect(detectRole(text)).toBe(role));
  it("aucun faux positif (« j'ai », « via », salutations)", () => {
    expect(detectRole("j'ai une question")).toBeNull();
    expect(detectRole("envoyé via le site")).toBeNull();
    expect(detectRole("hi")).toBeNull();
    expect(detectRole("bonjour, ça va ?")).toBeNull();
  });
});

const roleOffer = (id: string, title: string, domain: string, tools: string[], certs: string[] = []): MarketOffer =>
  ({ id, title, domain, profile_mode: "standard", publishedAt: "2026-11-01T00:00:00Z", rules: rules(tools, certs) });
const pool: MarketOffer[] = [
  roleOffer("d1", "Data Engineer junior", "data", ["custom:python", "custom:sql"], ["data"]),
  roleOffer("d2", "Data Scientist", "ai_ml", ["custom:python", "custom:scikit-learn"], ["ai_ml"]),
  roleOffer("o1", "Ingénieur DevOps", "devops_platform", ["custom:docker", "custom:kubernetes"], ["cloud"]),
  roleOffer("w1", "Développeur Full-Stack", "software_development", ["custom:react", "custom:node-js"]),
  roleOffer("b1", "Développeur Back-end Java", "software_development", ["custom:java", "custom:spring-boot"]),
];

describe("filtrage souple des offres par poste", () => {
  it("correspondances exactes (domaine, titre, compétences)", () => {
    const r = filterOffersForRole(pool, "data_ai");
    expect(r.mode).toBe("exact");
    expect(r.offers.map((o) => o.id).sort()).toEqual(["d1", "d2"]);
    expect(filterOffersForRole(pool, "backend").offers[0].id).toBe("b1");
    expect(filterOffersForRole(pool, "fullstack").offers[0].id).toBe("w1");
  });
  it("repli sur les offres les plus proches si une seule offre porte le nom", () => {
    const r = filterOffersForRole(pool, "cloud_devops");
    expect(r.mode).toBe("closest");
    expect(r.matched).toBe(1);
    expect(r.offers[0].id).toBe("o1");
  });
  it("repli explicite sur tout le marché si aucune offre n'est proche", () => {
    const r = filterOffersForRole(pool.filter((o) => o.id === "d1"), "mobile");
    expect(r).toMatchObject({ mode: "market", matched: 0 });
    expect(r.offers).toHaveLength(1);
  });
  it("pertinence chiffrée et déterministe", () => {
    expect(roleRelevance(pool[0], "data_ai")).toEqual({ score: 3 + 3 + 2, exact: true });
    expect(filterOffersForRole([...pool].reverse(), "data_ai")).toEqual(filterOffersForRole(pool, "data_ai"));
  });
});

describe("recommandations uniquement pour le poste choisi", () => {
  const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-12-01T00:00:00Z") };
  const me: Candidate = {
    projects: [{ id: "p", name: "P", publicRepo: true, pushedAt: null, commits: 9, isTeam: false, roleText: null, proofTier: 1, skills: [{ skill_id: "custom:python", evidence: "proven" }], tasks: [] }],
    certifications: [], experiences: [],
  };
  const catalog = [
    { cert_id: "dp-900", name: "Azure Data Fundamentals", issuer_id: "ms", issuer: "Microsoft", category_id: "data", default_tier: 1, level: "fondamental" },
    { cert_id: "cka", name: "Kubernetes Administrator", issuer_id: "cncf", issuer: "CNCF", category_id: "cloud", default_tier: 1, level: "professionnel" },
  ];
  const reco = buildRoleRecommendations({ role: "data_ai", offers: pool, candidate: me, cfg, catalog, heldCertIds: [] });
  it("certifications des seules catégories du poste (pas de Kubernetes pour la data)", () => {
    expect(reco.certifications.map((c) => c.cert.cert_id)).toEqual(["dp-900"]);
  });
  it("compétences clés du poste, croisées avec le profil", () => {
    expect(reco.keySkills.map((s) => s.skill_id)).toEqual(expect.arrayContaining(["custom:python", "custom:sql", "custom:scikit-learn"]));
    expect(reco.keySkills.map((s) => s.skill_id)).not.toContain("custom:docker");
    expect(reco.keySkills.find((s) => s.skill_id === "custom:python")!.coverage).toMatchObject({ has: true, proofTier: 1 });
  });
  it("projet phare du poste : compétences manquantes uniquement, preuve GitHub, gain réel", () => {
    const p = reco.projects[0];
    expect(p.id).toBe("role:data_ai");
    expect(p.skills.map((s) => s.skill_id).sort()).toEqual(["custom:scikit-learn", "custom:sql"]);
    expect(p.hypothesis.projects[0]).toMatchObject({ github: true, proofTier: 1 });
    expect(p.avgGain).toBeGreaterThan(0);
  });
  it("feuille de route bilingue et périmètre déclaré", () => {
    expect(reco).toMatchObject({ role: "data_ai", mode: "exact", totalOffers: 2 });
    expect(reco.roadmap[0].en).toMatch(/SQL/);
  });
});