import { describe, expect, it } from "vitest";
import { buildMarketRecommendations, impactOnOffers, marketDemand, type MarketOffer } from "@/lib/market";
import { applyHypothesis, decodeHypothesis, encodeHypothesis, positionFeedback, simulateDetailedWith, simulateWith, type WhatIfContext } from "@/lib/whatif";
import { scoreCandidate } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules } from "@/lib/scoring/types";

const cfg = { ...DEFAULT_CONFIG, verificationEnabled: true, now: new Date("2026-12-01T00:00:00Z") };
const rules = (tools: string[], extra: Partial<OfferRules["weights"]> = {}, certCats = ["cloud"]): OfferRules => ({
  labels: { "custom:python": "Python", "custom:sql": "SQL", "custom:docker": "Docker", develop_code: "Développer du code" },
  weights: { projects: 60, certifications: 40, experiences: 0, ...extra },
  projects: { requiredTools: tools.map((skill_id) => ({ skill_id, points: 3 })), desiredTools: [], tasks: [{ task_id: "develop_code", points: 2 }], reliability: [] },
  certifications: { categories: certCats, tierPoints: {}, certRules: [], issuerRules: [], capPoints: 5, maxPerCategory: 2, expiredFactor: 0.5 },
  experiences: { duration: null, missions: [], positionTypes: [], sectors: [] },
});
const empty: Candidate = { projects: [], certifications: [], experiences: [] };
const aws = { cert_id: "aws", name: "AWS Cloud Practitioner", issuer_id: "aws", issuer: "AWS", category_id: "cloud", default_tier: 1, level: "fondamental" };
const azure = { cert_id: "az", name: "Azure Solutions Architect", issuer_id: "ms", issuer: "Microsoft", category_id: "cloud", default_tier: 1, level: "expert" };
const offers: MarketOffer[] = [
  { id: "o1", title: "A", domain: "data", profile_mode: "standard", rules: rules(["custom:python", "custom:sql"]) },
  { id: "o2", title: "B", domain: "data", profile_mode: "specialist", rules: rules(["custom:python"]) },
  { id: "o3", title: "C", domain: "devops_platform", profile_mode: "standard", rules: rules(["custom:docker"], { projects: 100, certifications: 0 }, []) },
];

describe("demande du marché", () => {
  const d = marketDemand(offers);
  it("fréquence et poids = points sur 100 que l'élément peut rapporter", () => {
    const py = d.skills.find((s) => s.skill_id === "custom:python")!;
    expect(py.offers).toBe(2);
    expect(py.requiredIn).toBe(2);
    // o1 : 60 × 3/8 = 22,5 ; o2 : 60 × 3/5 = 36 => 58,5
    expect(py.weight).toBeCloseTo(58.5, 9);
    expect(d.skills[0].skill_id).toBe("custom:docker"); // 100 × 3/5 = 60, la plus valorisée
    expect(d.certCategories).toEqual([{ category_id: "cloud", offers: 2, share: 2 / 3, weight: 80 }]);
    expect(d.specialistOffers).toBe(1);
  });
  it("déterministe et vide sans offre", () => {
    expect(marketDemand(offers)).toEqual(d);
    expect(marketDemand([])).toMatchObject({ totalOffers: 0, skills: [], certCategories: [] });
  });
});

describe("recommandations certifications et projets", () => {
  const rec = buildMarketRecommendations({ offers, candidate: empty, cfg, catalog: [azure, aws], heldCertIds: [] });
  it("certification : impact réel, effort, explication ; plus rentable (moins d'effort) d'abord", () => {
    expect(rec.certifications.map((c) => c.cert.cert_id)).toEqual(["aws", "az"]);
    const r = rec.certifications[0];
    expect(r.offersImproved).toBe(2);
    // Mode final : certification déclarée => 5 × 0,3 = 1,5 pt sur 5, × 40 % = 12 pts sur 2 offres, 0 sur la 3e.
    expect(r.avgGain).toBeCloseTo((12 + 12 + 0) / 3, 9);
    expect(r.why.join(" ")).toMatch(/2 offre\(s\) sur 3/);
    expect(r.hypothesis).toEqual({ certIds: ["aws"], projects: [] });
  });
  it("certification déjà détenue : jamais recommandée", () => {
    const r2 = buildMarketRecommendations({ offers, candidate: empty, cfg, catalog: [aws], heldCertIds: ["aws"] });
    expect(r2.certifications).toEqual([]);
  });
  it("idées de projets par domaine, avec compétences manquantes, livrables et preuve GitHub", () => {
    const data = rec.projects.find((p) => p.domain === "data")!;
    expect(data.skills.map((s) => s.skill_id)).toEqual(["custom:python", "custom:sql"]);
    expect(data.deliverables.join(" ")).toMatch(/GitHub public/);
    expect(data.hypothesis.projects[0]).toMatchObject({ proofTier: 1, github: true });
    expect(data.avgGain).toBeGreaterThan(0);
  });
  it("compétence déjà prouvée : exclue de l'idée de projet", () => {
    const me: Candidate = { ...empty, projects: [{ id: "p", name: "P", publicRepo: true, pushedAt: null, commits: 0, isTeam: false, roleText: null, tasks: [], skills: [{ skill_id: "custom:python", evidence: "proven" }] }] };
    const r = buildMarketRecommendations({ offers, candidate: me, cfg, catalog: [], heldCertIds: [] });
    expect(r.projects.find((p) => p.domain === "data")!.skills.map((s) => s.skill_id)).toEqual(["custom:sql"]);
  });
  it("impact nul sans offre", () => {
    expect(impactOnOffers([], empty, cfg, { certIds: [], projects: [] }, [])).toEqual({ avgGain: 0, maxGain: 0, offersImproved: 0 });
  });
});

describe("simulateur enrichi", () => {
  const r = rules(["custom:python", "custom:sql"]);
  const ctx = (): WhatIfContext => ({
    applicationId: "x", offerId: "o", status: "rejected", rules: r, candidate: empty, cfg,
    current: scoreCandidate(r, empty, cfg), others: [90, 70, 40, 10], shortlistTotals: [70],
  });
  it("niveaux de preuve simulés = confiance réelle (mode final)", () => {
    const pts = (tier: 1 | 2 | 3 | 4) => scoreCandidate(r, applyHypothesis(empty, { certIds: [], projects: [{ skills: ["custom:python"], tasks: [], github: false, proofTier: tier }] }, [], cfg.now), cfg).points.projects.obtained;
    expect([pts(1), pts(2), pts(3), pts(4)].map((x) => Math.round(x * 100) / 100)).toEqual([3, 2.25, 1.35, 0.6]);
  });
  it("décomposition par catégorie cohérente avec le total et gains marginaux triés", () => {
    const h = { certIds: ["aws"], projects: [{ name: "API", skills: ["custom:python"], tasks: ["develop_code"], github: true, proofTier: 1 as const }] };
    const d = simulateDetailedWith(ctx(), h, [aws]);
    const sum = d.categories.reduce((s, c) => s + c.after, 0) + d.adjustmentAfter;
    expect(sum).toBeCloseTo(d.score, 9);
    // Projet prouvé (niveau 1) : 60 × 5/8 = 37,5 pts > certification déclarée en mode final : 40 × 1,5/5 = 12 pts.
    expect(d.marginal.map((m) => m.key)).toEqual(["project:0", "cert:aws"]);
    expect(d.marginal[0].gain).toBeCloseTo(37.5, 9);
    expect(d.marginal[1].gain).toBeCloseTo(12, 9);
    expect(d.rankAfter).toBeLessThan(d.rankBefore);
    expect(simulateWith(ctx(), h, [aws]).score).toBe(d.score); // même calcul que l'API historique
  });
  it("lecture pure : aucune mutation du candidat ni des règles", () => {
    const c = ctx();
    const snap = JSON.stringify([c.candidate, c.rules]);
    simulateDetailedWith(c, { certIds: ["aws"], projects: [{ skills: ["custom:sql"], tasks: [], github: true }] }, [aws]);
    expect(JSON.stringify([c.candidate, c.rules])).toBe(snap);
  });
  it("hypothèse transmise par lien : aller-retour, rejet des contenus invalides", () => {
    const h = { certIds: ["aws"], projects: [{ name: "P", skills: ["custom:python"], tasks: [], github: true, proofTier: 1 as const }] };
    expect(decodeHypothesis(encodeHypothesis(h))).toMatchObject(h);
    expect(decodeHypothesis("pas-du-base64-json")).toBeNull();
    expect(decodeHypothesis(Buffer.from(JSON.stringify({ certIds: "x" })).toString("base64url"))).toBeNull();
    expect(decodeHypothesis("a".repeat(5000))).toBeNull();
  });
});

describe("retour post-résultats", () => {
  const r = rules(["custom:python"]);
  const make = (cand: Candidate, others: number[], status = "rejected"): WhatIfContext => ({
    applicationId: "x", offerId: "o", status, rules: r, candidate: cand, cfg, current: scoreCandidate(r, cand, cfg), others, shortlistTotals: [],
  });
  const strong: Candidate = { ...empty, projects: [{ id: "p", name: "P", publicRepo: true, pushedAt: null, commits: 0, isTeam: false, roleText: null, skills: [{ skill_id: "custom:python", evidence: "proven" }], tasks: [{ task_id: "develop_code", evidence: "proven" }] }] };
  it("tête de classement : ton positif, points forts listés", () => {
    const f = positionFeedback(make(strong, [10, 5]));
    expect(f.tone).toBe("success");
    expect(f.headline).toMatch(/trio de tête/);
    expect(f.strengths.some((s) => s.includes("Python"))).toBe(true);
  });
  it("sous la médiane : écart chiffré et leviers issus des pistes", () => {
    const f = positionFeedback(make(empty, [90, 80, 70, 60]), [{ id: "a", kind: "project", title: "Projet ciblé", detail: "", hypothesis: { certIds: [], projects: [] }, gain: 12.5, rankAfter: 3 }]);
    expect(f.tone).toBe("warning");
    expect(f.headline).toMatch(/en dessous de la médiane \(5e sur 5\)/);
    expect(f.detail).toMatch(/70,0 pts/);
    expect(f.levers[0]).toBe("Projet ciblé : +12,5 pts (rang estimé 3e sur 5)");
  });
  it("admis : message de félicitations", () => {
    expect(positionFeedback(make(empty, [1], "accepted")).headline).toMatch(/retenue/);
  });
});
