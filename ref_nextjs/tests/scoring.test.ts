import { describe, expect, it } from "vitest";
import { compatibility, displayScore, rankCandidates, resolveTier, scoreCandidate, ScoringError } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules, type ScoringConfig } from "@/lib/scoring/types";

const NOW = new Date("2026-12-01T00:00:00Z");
const testCfg: ScoringConfig = { ...DEFAULT_CONFIG, verificationEnabled: false, now: NOW };
const prodCfg: ScoringConfig = { ...testCfg, verificationEnabled: true };

/** Offre « Data Engineer junior (PFE) » de la section 8.6. */
function offer(): OfferRules {
  return {
    weights: { projects: 45, certifications: 35, experiences: 20 },
    projects: {
      requiredTools: [{ skill_id: "python", points: 3 }, { skill_id: "sql", points: 3 }],
      desiredTools: [{ skill_id: "docker", points: 1 }, { skill_id: "airflow", points: 1 }],
      tasks: [{ task_id: "build_pipelines", points: 2 }, { task_id: "clean_data", points: 2 }],
      reliability: [{ signal: "public_link", points: 1 }, { signal: "active_repo", points: 1 }],
    },
    certifications: {
      categories: ["data"], tierPoints: {}, certRules: [], issuerRules: [],
      capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5,
    },
    experiences: {
      duration: { over24: 5, from12to24: 3, under12: 1 },
      missions: [{ mission_id: "build_pipelines", points: 2 }, { mission_id: "develop_code", points: 2 }],
      positionTypes: [], sectors: [],
    },
  };
}

/** Candidat de référence de la section 8.6. */
function candidate(): Candidate {
  return {
    projects: [{
      id: "p1", name: "Pipeline", publicRepo: true, pushedAt: "2026-11-01T00:00:00Z", commits: 30, isTeam: false, roleText: null,
      skills: [
        { skill_id: "python", evidence: "proven" }, { skill_id: "sql", evidence: "proven" }, { skill_id: "docker", evidence: "proven" },
      ],
      tasks: [{ task_id: "build_pipelines", evidence: "declared" }],
    }],
    certifications: [
      { id: "c1", name: "DP-900", cert_id: "dp-900", issuer_id: "microsoft", category_id: "data", default_tier: 1, pending: false, verification: "declared", expires_at: null },
      { id: "c2", name: "dbt Analytics Engineering", cert_id: "dbt", issuer_id: "dbt-labs", category_id: "data", default_tier: 2, pending: false, verification: "declared", expires_at: null },
    ],
    experiences: [{ id: "e1", label: "Stage", months: 3, missions: ["build_pipelines", "develop_code"], position_type: "stage", sector: null }],
  };
}

const empty: Candidate = { projects: [], certifications: [], experiences: [] };

describe("exemple de référence 8.6", () => {
  const r = scoreCandidate(offer(), candidate(), testCfg);
  it("total = 74,47 (affiché 74,5, compatibilité 74 %)", () => {
    expect(Math.round(r.total * 100) / 100).toBe(74.47);
    expect(displayScore(r.total)).toBe("74.5");
    expect(compatibility(r.total)).toBe(74);
  });
  it("détail par catégorie : 11/14, 8/10, 5/9", () => {
    expect(r.points.projects).toEqual({ obtained: 11, max: 14 });
    expect(r.points.certifications).toEqual({ obtained: 8, max: 10 });
    expect(r.points.experiences).toEqual({ obtained: 5, max: 9 });
    expect(Math.round(45 * r.s_projects * 100) / 100).toBe(35.36);
    expect(Math.round(20 * r.s_experiences * 100) / 100).toBe(11.11);
  });
  it("chaque point a une raison lisible", () => {
    const py = r.breakdown.find((b) => b.key === "python")!;
    expect(py.reason).toContain("+3");
    expect(py.reason).toContain("Pipeline");
    expect(r.breakdown.every((b) => b.reason.length > 0)).toBe(true);
  });
});

describe("cas de référence 18", () => {
  it("candidat sans preuve : score 0, mais résultat produit (classé, pas supprimé)", () => {
    const r = scoreCandidate(offer(), empty, testCfg);
    expect(r.total).toBe(0);
    expect(r.breakdown.length).toBeGreaterThan(0);
  });
  it("mode final + preuves seulement déclarées : score réduit selon 8.2", () => {
    const c = candidate();
    c.projects[0].skills = c.projects[0].skills.map((s) => ({ ...s, evidence: "declared" as const }));
    const test = scoreCandidate(offer(), c, testCfg).total;
    const prod = scoreCandidate(offer(), c, prodCfg).total;
    expect(prod).toBeLessThan(test);
    // projets : 3×0,3 + 3×0,3 + 1×0,3 + 2×0,3 + 1 + 1 = 4,7 ; certifs : (5+3)×0,3 = 2,4
    expect(scoreCandidate(offer(), c, prodCfg).points.projects.obtained).toBeCloseTo(4.7, 9);
    expect(scoreCandidate(offer(), c, prodCfg).points.certifications.obtained).toBeCloseTo(2.4, 9);
  });
});

describe("propriétés (8.7)", () => {
  it("déterministe : mêmes entrées, mêmes sorties", () => {
    expect(scoreCandidate(offer(), candidate(), testCfg)).toEqual(scoreCandidate(offer(), candidate(), testCfg));
  });
  it("ajouter une preuve ne diminue jamais le score", () => {
    const base = scoreCandidate(offer(), candidate(), prodCfg).total;
    const c = candidate();
    c.projects.push({ ...c.projects[0], id: "p2", name: "Autre", skills: [{ skill_id: "airflow", evidence: "declared" }, { skill_id: "python", evidence: "declared" }], tasks: [] });
    c.certifications.push({ ...c.certifications[1], id: "c3", name: "Autre cert", cert_id: "x", default_tier: 3 });
    c.experiences.push({ id: "e2", label: "CDI", months: 30, missions: [], position_type: "cdi", sector: null });
    expect(scoreCandidate(offer(), c, prodCfg).total).toBeGreaterThanOrEqual(base);
  });
  it("le score reste entre 0 et 100, sans NaN", () => {
    const c = candidate();
    c.experiences[0].months = Number.NaN;
    c.projects.push({ ...c.projects[0], id: "p9", pushedAt: "invalide", commits: Number.NaN });
    for (const cfg of [testCfg, prodCfg]) {
      const r = scoreCandidate(offer(), c, cfg);
      expect(Number.isNaN(r.total)).toBe(false);
      expect(r.total).toBeGreaterThanOrEqual(0);
      expect(r.total).toBeLessThanOrEqual(100);
    }
  });
  it("l'ordre des critères et des éléments ne change rien", () => {
    const o = offer();
    o.projects.requiredTools.reverse();
    o.projects.tasks.reverse();
    o.experiences.missions.reverse();
    const c = candidate();
    c.certifications.reverse();
    c.projects[0].skills.reverse();
    expect(scoreCandidate(o, c, testCfg).total).toBe(scoreCandidate(offer(), candidate(), testCfg).total);
  });
  it("profil parfait = 100", () => {
    const c = candidate();
    c.projects[0].skills.push({ skill_id: "airflow", evidence: "proven" });
    c.projects[0].tasks.push({ task_id: "clean_data", evidence: "proven" });
    c.certifications.push({ ...c.certifications[0], id: "c4", name: "Azure DE", cert_id: "dp-203" });
    c.experiences[0].months = 30;
    expect(scoreCandidate(offer(), c, testCfg).total).toBe(100);
  });
});

describe("pondérations", () => {
  it("refuse une somme différente de 100", () => {
    const o = offer();
    o.weights.projects = 50;
    expect(() => scoreCandidate(o, empty, testCfg)).toThrow(ScoringError);
  });
  it("refuse un poids non nul sur une catégorie sans critère", () => {
    const o = offer();
    o.certifications.categories = [];
    expect(() => scoreCandidate(o, empty, testCfg)).toThrow(/Certifications/);
  });
  it("accepte une catégorie sans critère si son poids est 0", () => {
    const o = offer();
    o.certifications.categories = [];
    o.weights = { projects: 80, certifications: 0, experiences: 20 };
    expect(() => scoreCandidate(o, candidate(), testCfg)).not.toThrow();
  });
  it("refuse un poids négatif", () => {
    const o = offer();
    o.weights = { projects: 120, certifications: -20, experiences: 0 };
    expect(() => scoreCandidate(o, empty, testCfg)).toThrow(ScoringError);
  });
});

describe("projets", () => {
  it("union des preuves : un outil compté une seule fois avec la meilleure preuve", () => {
    const c = candidate();
    c.projects.push({ ...c.projects[0], id: "p2", name: "B", skills: [{ skill_id: "python", evidence: "declared" }] });
    const r = scoreCandidate(offer(), c, prodCfg);
    const py = r.breakdown.filter((b) => b.key === "python");
    expect(py).toHaveLength(1);
    expect(py[0].points_obtained).toBe(3);
  });
  it("multiplicateurs du mode final : 1 / 0,6 / 0,3 / 0", () => {
    const pts = (ev: "proven" | "link" | "declared" | "failed") => {
      const c = candidate();
      c.projects[0].skills = [{ skill_id: "python", evidence: ev }];
      return scoreCandidate(offer(), c, prodCfg).breakdown.find((b) => b.key === "python")!.points_obtained;
    };
    expect([pts("proven"), pts("link"), pts("declared"), pts("failed")].map((x) => Math.round(x * 100) / 100)).toEqual([3, 1.8, 0.9, 0]);
  });
  it("mode test : tout élément déclaré reçoit 1,0", () => {
    const c = candidate();
    c.projects[0].skills = [{ skill_id: "python", evidence: "declared" }];
    expect(scoreCandidate(offer(), c, testCfg).breakdown.find((b) => b.key === "python")!.points_obtained).toBe(3);
  });
  it("dépôt actif : push > 180 jours ou < 5 commits => pas de point", () => {
    const old = candidate();
    old.projects[0].pushedAt = "2025-01-01T00:00:00Z";
    expect(scoreCandidate(offer(), old, testCfg).breakdown.find((b) => b.key === "active_repo")!.points_obtained).toBe(0);
    const few = candidate();
    few.projects[0].commits = 4;
    expect(scoreCandidate(offer(), few, testCfg).breakdown.find((b) => b.key === "active_repo")!.points_obtained).toBe(0);
  });
  it("rôle précisé : projet d'équipe avec au moins 20 caractères", () => {
    const o = offer();
    o.projects.reliability.push({ signal: "role_specified", points: 1 });
    const c = candidate();
    c.projects[0].isTeam = true;
    c.projects[0].roleText = "court";
    expect(scoreCandidate(o, c, testCfg).breakdown.find((b) => b.key === "role_specified")!.points_obtained).toBe(0);
    c.projects[0].roleText = "Responsable du pipeline d'ingestion";
    expect(scoreCandidate(o, c, testCfg).breakdown.find((b) => b.key === "role_specified")!.points_obtained).toBe(1);
  });
});

describe("certifications", () => {
  it("seules les catégories choisies comptent", () => {
    const c = candidate();
    c.certifications.push({ ...c.certifications[0], id: "c9", name: "AWS CCP", category_id: "cloud" });
    expect(scoreCandidate(offer(), c, testCfg).points.certifications.obtained).toBe(8);
  });
  it("au plus 2 certifications par catégorie, les meilleures", () => {
    const c = candidate();
    c.certifications.push({ ...c.certifications[0], id: "c5", name: "Tier 3", cert_id: "t3", default_tier: 3 });
    expect(scoreCandidate(offer(), c, testCfg).points.certifications.obtained).toBe(8);
  });
  it("plafond cap_points", () => {
    const o = offer();
    o.certifications.maxPerCategory = 5;
    const c = candidate();
    c.certifications.push({ ...c.certifications[0], id: "c6", name: "Autre T1", cert_id: "t1b" });
    const r = scoreCandidate(o, c, testCfg);
    expect(r.points.certifications.obtained).toBe(13);
    expect(r.s_certifications).toBe(1);
  });
  it("certification expirée : facteur 0,5", () => {
    const c = candidate();
    c.certifications[0].expires_at = "2025-01-01";
    expect(scoreCandidate(offer(), c, testCfg).points.certifications.obtained).toBe(5.5);
  });
  it("pending_review compte au tier 3", () => {
    const c = candidate();
    c.certifications = [{ ...c.certifications[0], pending: true, default_tier: null, cert_id: null }];
    expect(scoreCandidate(offer(), c, testCfg).points.certifications.obtained).toBe(1);
  });
  it("ordre de résolution du tier : certification > émetteur > catalogue > 3", () => {
    const o = offer();
    const cert = candidate().certifications[1];
    expect(resolveTier(cert, "data", o).tier).toBe(2);
    o.certifications.issuerRules.push({ issuer_id: "dbt-labs", category_id: "data", tier: 1, points: 5 });
    expect(resolveTier(cert, "data", o).points).toBe(5);
    o.certifications.certRules.push({ cert_id: "dbt", category_id: "data", tier: 3, points: 1 });
    expect(resolveTier(cert, "data", o).points).toBe(1);
    expect(resolveTier({ ...cert, cert_id: null, issuer_id: null, default_tier: null }, "data", offer()).tier).toBe(3);
  });
  it("points de tier personnalisés par l'offre", () => {
    const o = offer();
    o.certifications.tierPoints = { data: { 1: 8, 2: 2 } };
    expect(scoreCandidate(o, candidate(), testCfg).points.certifications.obtained).toBe(10);
  });
});

describe("expériences", () => {
  it("seuils de durée : < 12 => 1, 12 à 24 => 3, > 24 => 5", () => {
    const pts = (months: number) => {
      const c = candidate();
      c.experiences[0].months = months;
      return scoreCandidate(offer(), c, testCfg).breakdown.find((b) => b.key === "duration")!.points_obtained;
    };
    expect([pts(11), pts(12), pts(24), pts(25)]).toEqual([1, 3, 3, 5]);
  });
  it("expérience non pertinente : aucune durée comptée", () => {
    const c = candidate();
    c.experiences = [{ id: "e", label: "Vente", months: 40, missions: ["user_support"], position_type: "cdi", sector: "commerce" }];
    expect(scoreCandidate(offer(), c, testCfg).points.experiences.obtained).toBe(0);
  });
  it("type de poste et secteur : comptés une seule fois et rendent l'expérience pertinente", () => {
    const o = offer();
    o.experiences.sectors = [{ value: "logistique", points: 2 }];
    const c = candidate();
    c.experiences = [
      { id: "a", label: "A", months: 10, missions: [], position_type: "stage", sector: "logistique" },
      { id: "b", label: "B", months: 10, missions: [], position_type: "stage", sector: "logistique" },
    ];
    const r = scoreCandidate(o, c, testCfg);
    expect(r.breakdown.find((b) => b.key === "logistique")!.points_obtained).toBe(2);
    expect(r.breakdown.find((b) => b.key === "duration")!.points_obtained).toBe(3);
    expect(r.points.experiences.max).toBe(11);
  });
});

describe("classement et départage", () => {
  const mk = (total: number, sp: number, sc: number, at: string, id: string) => ({
    id, appliedAt: at,
    result: { engine_version: "x", total, s_projects: sp, s_certifications: sc, s_experiences: 0, points: {} as never, breakdown: [] },
  });
  it("départage par projets, puis certifications, puis date de candidature", () => {
    const r = rankCandidates([
      mk(50, 0.5, 0.5, "2026-01-03", "c"), mk(50, 0.6, 0.1, "2026-01-02", "a"), mk(50, 0.5, 0.5, "2026-01-01", "b"), mk(0, 0, 0, "2026-01-01", "z"),
    ]);
    expect(r.map((x) => x.id)).toEqual(["a", "b", "c", "z"]);
    expect(r[1].tieBreak).toBe("projects");
    expect(r[2].tieBreak).toBe("applied_at");
    expect(r[3].rank).toBe(4); // score 0 : dernier, jamais supprimé
  });
});
