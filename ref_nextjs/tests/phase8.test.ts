import { describe, expect, it } from "vitest";
import { profileAdjustment, rankCandidates, scoreCandidate, PROFILE_MODE_PARAMS } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules, type ProfileMode } from "@/lib/scoring/types";
import { applyHypothesis, cohortPosition, cohortSummary, simulateWith, type WhatIfContext } from "@/lib/whatif";

const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-12-01T00:00:00Z") };

function rules(mode?: ProfileMode): OfferRules {
  return {
    ...(mode ? { profileMode: mode } : {}),
    weights: { projects: 50, certifications: 30, experiences: 20 },
    projects: { requiredTools: [{ skill_id: "a", points: 1 }, { skill_id: "b", points: 1 }], desiredTools: [], tasks: [], reliability: [] },
    certifications: { categories: ["data"], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
    experiences: { duration: null, missions: [{ mission_id: "m1", points: 2 }, { mission_id: "m2", points: 2 }], positionTypes: [], sectors: [] },
  };
}
const project = (skills: { id: string; ev: "proven" | "declared" }[]) => ({
  id: "p", name: "P", skills: skills.map((s) => ({ skill_id: s.id, evidence: s.ev })), tasks: [], publicRepo: false, pushedAt: null, commits: 0, isTeam: false, roleText: null,
});
/** Extrême : 100 % prouvé sur Projets (poids 50), 0 ailleurs => 50. */
const extreme: Candidate = { projects: [project([{ id: "a", ev: "proven" }, { id: "b", ev: "proven" }])], certifications: [], experiences: [] };
/** Régulier : 50 % partout => 50. */
const regular: Candidate = {
  projects: [project([{ id: "a", ev: "proven" }])],
  certifications: [{ id: "c", name: "C", cert_id: "c", issuer_id: "i", category_id: "data", default_tier: 1, pending: false, verification: "declared", expires_at: null }],
  experiences: [{ id: "e", label: "E", months: 3, missions: ["m1"], position_type: null, sector: null }],
};

describe("stratégie de profil", () => {
  it("standard (par défaut) : total inchangé, égalité à 50", () => {
    for (const r of [rules(), rules("standard")]) {
      expect(scoreCandidate(r, extreme, cfg).total).toBe(50);
      expect(scoreCandidate(r, regular, cfg).total).toBe(50);
      expect(scoreCandidate(r, regular, cfg).profile_adjustment).toBe(0);
    }
  });
  const order = (mode: ProfileMode) => rankCandidates([
    { id: "extreme", appliedAt: "2026-01-01", result: scoreCandidate(rules(mode), extreme, cfg) },
    { id: "regular", appliedAt: "2026-01-02", result: scoreCandidate(rules(mode), regular, cfg) },
  ]).map((x) => x.id);
  it("balanced : le profil régulier passe devant", () => {
    expect(order("balanced")).toEqual(["regular", "extreme"]);
    // 12 × √(0,5·0 + 0,3·1 + 0,2·1) = 8,49 de pénalité
    expect(scoreCandidate(rules("balanced"), extreme, cfg).total).toBeCloseTo(50 - 12 * Math.sqrt(0.5), 9);
  });
  it("specialist : le profil extrême prouvé sur le critère principal passe devant", () => {
    expect(order("specialist")).toEqual(["extreme", "regular"]);
    expect(scoreCandidate(rules("specialist"), extreme, cfg).total).toBe(50 + PROFILE_MODE_PARAMS.specialistBonusCap);
    expect(scoreCandidate(rules("specialist"), regular, cfg).total).toBe(50);
  });
  it("specialist : pas de bonus si la maîtrise n'est que déclarée", () => {
    const declared: Candidate = { ...extreme, projects: [project([{ id: "a", ev: "declared" }, { id: "b", ev: "declared" }])] };
    expect(scoreCandidate(rules("specialist"), declared, cfg).total).toBe(50);
  });
  it("bornes : jamais sous 0 ni au-dessus de 100", () => {
    const empty: Candidate = { projects: [], certifications: [], experiences: [] };
    expect(scoreCandidate(rules("balanced"), empty, cfg).total).toBe(0);
    expect(profileAdjustment("specialist", { projects: 100, certifications: 0, experiences: 0 }, { projects: 1, certifications: 0, experiences: 0 }, { projects: 1, certifications: 0, experiences: 0 })).toBe(8);
  });
});

describe("indice de preuve", () => {
  it("profil prouvé > profil déclaratif à score brut égal", () => {
    const declared: Candidate = { ...extreme, projects: [project([{ id: "a", ev: "declared" }, { id: "b", ev: "declared" }])] };
    const p = scoreCandidate(rules(), extreme, cfg);
    const d = scoreCandidate(rules(), declared, cfg);
    expect(p.total).toBe(d.total);
    expect(p.trust_score).toBe(100);
    expect(d.trust_score).toBe(0);
  });
  it("profil mixte : certification validée au catalogue comptée comme vérifiée, expérience non", () => {
    const t = scoreCandidate(rules(), regular, cfg).trust_score!;
    // contributions : projets 25 (prouvé), certifications 15 (catalogue), expériences 10 (déclaré) => 40/50
    expect(t).toBeCloseTo(80, 9);
  });
  it("aucun point : indice 0, pas de NaN", () => {
    expect(scoreCandidate(rules(), { projects: [], certifications: [], experiences: [] }, cfg).trust_score).toBe(0);
  });
});

describe("cohorte et simulateur (pur)", () => {
  it("rang et percentile", () => {
    expect(cohortPosition([80, 60, 40], 50)).toEqual({ rank: 3, n: 4, percentile: 33 });
    expect(cohortPosition([], 10)).toEqual({ rank: 1, n: 1, percentile: 100 });
  });
  const ctx = (): WhatIfContext => {
    const r = rules();
    const candidate: Candidate = { projects: [], certifications: [], experiences: [] };
    return { applicationId: "x", offerId: "o", status: "rejected", rules: r, candidate, cfg, current: scoreCandidate(r, candidate, cfg), others: [60, 45, 30, 20], shortlistTotals: [45] };
  };
  it("résumé : rang, écart au top 3 et au seuil de présélection", () => {
    expect(cohortSummary(ctx())).toMatchObject({ rank: 5, n: 5, gapTop3: 30, gapShortlist: 45 });
  });
  it("simulation : un projet prouvé fait gagner des points et des places, sans modifier le candidat", () => {
    const c = ctx();
    const before = JSON.stringify(c.candidate);
    const res = simulateWith(c, { certIds: [], projects: [{ skills: ["a", "b"], tasks: [], github: true }] }, []);
    expect(res.delta).toBe(50);
    expect(res.rankBefore).toBe(5);
    expect(res.rankAfter).toBe(2);
    expect(res.trustAfter).toBe(100);
    expect(JSON.stringify(c.candidate)).toBe(before);
    expect(Object.keys(res).sort()).toEqual(["cohortSize", "delta", "percentileAfter", "rankAfter", "rankBefore", "score", "trustAfter", "trustBefore"]);
  });
  it("certification hypothétique déjà détenue ou inconnue du catalogue : ignorée", () => {
    const c = applyHypothesis(regular, { certIds: ["c", "inconnue"], projects: [] }, [{ cert_id: "c", name: "C", issuer_id: "i", issuer: null, category_id: "data", default_tier: 1 }], cfg.now);
    expect(c.certifications).toHaveLength(1);
  });
});
