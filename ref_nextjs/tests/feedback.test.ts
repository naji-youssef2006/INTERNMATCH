import { describe, expect, it } from "vitest";
import { companyInsights, improvementTips, keySkills, MAX_TIPS } from "@/lib/feedback";
import { scoreCandidate } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules } from "@/lib/scoring/types";

const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-12-01T00:00:00Z") };
const rules = (): OfferRules => ({
  labels: { "custom:python": "Python", "custom:sql": "SQL", "custom:docker": "Docker" },
  weights: { projects: 45, certifications: 35, experiences: 20 },
  projects: {
    requiredTools: [{ skill_id: "custom:python", points: 3 }, { skill_id: "custom:sql", points: 3 }],
    desiredTools: [{ skill_id: "custom:docker", points: 1 }],
    tasks: [{ task_id: "build_pipelines", points: 2 }, { task_id: "clean_data", points: 2 }],
    reliability: [{ signal: "public_link", points: 1 }, { signal: "active_repo", points: 1 }],
  },
  certifications: { categories: ["data"], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
  experiences: { duration: { over24: 5, from12to24: 3, under12: 1 }, missions: [{ mission_id: "build_pipelines", points: 2 }, { mission_id: "develop_code", points: 2 }], positionTypes: [], sectors: [] },
});
const weak: Candidate = {
  projects: [{ id: "p", name: "P", skills: [{ skill_id: "custom:docker", evidence: "proven" }], tasks: [], publicRepo: false, pushedAt: null, commits: 0, isTeam: false, roleText: null }],
  certifications: [], experiences: [],
};
const certs = [{ name: "Databricks DE Associate", category_id: "data", tier: 1 }, { name: "Snowflake SnowPro", category_id: "data", tier: 2 }];

describe("compétences clés ✓/✗", () => {
  it("outils indispensables d'abord, statut acquis/à acquérir", () => {
    const k = keySkills(scoreCandidate(rules(), weak, cfg), rules());
    expect(k.map((x) => [x.label, x.ok, x.required])).toEqual([["Python", false, true], ["SQL", false, true], ["Docker", true, false]]);
  });
});

describe("pistes « Pourquoi ? »", () => {
  const r = scoreCandidate(rules(), weak, cfg);
  const tips = improvementTips(r, rules(), certs);
  it(`au plus ${MAX_TIPS} pistes, classées par points perdus`, () => {
    expect(tips.length).toBe(MAX_TIPS);
    for (let i = 1; i < tips.length; i++) expect(tips[i - 1].lost).toBeGreaterThanOrEqual(tips[i].lost);
  });
  it("la plus grosse perte en premier : certifications (35 pts)", () => {
    expect(tips[0].criterion).toBe("certification");
    expect(tips[0].text).toContain("Databricks DE Associate");
    expect(tips[0].lost).toBeCloseTo(35, 9);
  });
  it("pistes concrètes pour les outils", () => {
    expect(tips.some((t) => t.text === "Acquérir Python et l'utiliser dans un projet")).toBe(true);
  });
  it("profil complet : aucune piste", () => {
    const full: Candidate = {
      projects: [{ id: "p", name: "P", publicRepo: true, pushedAt: "2026-11-20T00:00:00Z", commits: 9, isTeam: false, roleText: null,
        skills: ["custom:python", "custom:sql", "custom:docker"].map((skill_id) => ({ skill_id, evidence: "proven" as const })),
        tasks: [{ task_id: "build_pipelines", evidence: "proven" }, { task_id: "clean_data", evidence: "proven" }] }],
      certifications: [1, 2].map((i) => ({ id: `c${i}`, name: `C${i}`, cert_id: `c${i}`, issuer_id: null, category_id: "data", default_tier: 1 as const, pending: false, verification: "proven" as const, expires_at: null })),
      experiences: [{ id: "e", label: "E", months: 30, missions: ["build_pipelines", "develop_code"], position_type: "cdi", sector: null }],
    };
    expect(improvementTips(scoreCandidate(rules(), full, cfg), rules(), certs)).toEqual([]);
  });
});

describe("suggestions entreprise (11.2)", () => {
  const item = (key: string, criterion: string, ok: boolean) => ({ category: "projects" as const, criterion, key, points_possible: 3, points_obtained: ok ? 3 : 0, evidence: null, reason: "" });
  const cands = Array.from({ length: 10 }, (_, i) => ({
    breakdown: [item("custom:python", "required_tool", true), item("custom:sql", "required_tool", i === 0 ? false : false)],
    s: { projects: 0.5, certifications: 0, experiences: 0.4 },
  }));
  const { insights, histogram, sample } = companyInsights(cands, rules());
  it("critère très rare, peu discriminant, pondération à revoir", () => {
    expect(insights.map((i) => i.kind).sort()).toEqual(["not_discriminant", "rare_required", "revise_weight"]);
    expect(insights.find((i) => i.kind === "rare_required")?.text).toContain("SQL");
    expect(insights.find((i) => i.kind === "revise_weight")?.key).toBe("certifications");
  });
  it("histogramme par tranches de 10", () => {
    expect(sample).toBe(10);
    expect(histogram[3]).toBe(10); // 45×0,5 + 20×0,4 = 30,5
  });
  it("pas de suggestion sous l'échantillon minimal", () => {
    expect(companyInsights(cands.slice(0, 3), rules()).insights).toEqual([]);
  });
});
