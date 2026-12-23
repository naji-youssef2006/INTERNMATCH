import { describe, expect, it } from "vitest";
import { addItem, filterOptions, removeItem, resolveTyped } from "@/lib/search";
import { normalizeWeights, weightsTotal } from "@/lib/scoring/weights";
import { scoreCandidate, RELATED_TOOLS_PARAMS } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules } from "@/lib/scoring/types";
import { experienceSchema, projectSchema } from "@/lib/profile/schemas";
import { serializeEntries } from "@/lib/draft";

const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-12-01T00:00:00Z") };

describe("recherche dans les listes (SearchableSelect)", () => {
  const cities = ["Casablanca", "Fès", "Meknès", "Rabat", "Salé"].map((c) => ({ value: c, label: c }));
  it("insensible à la casse et aux accents", () => {
    expect(filterOptions(cities, "FES").map((o) => o.value)).toEqual(["Fès"]);
    expect(filterOptions(cities, "meknes").map((o) => o.value)).toEqual(["Meknès"]);
    expect(filterOptions(cities, "sale").map((o) => o.value)).toEqual(["Salé"]);
  });
  it("au clic (saisie vide) : toutes les options ; libellés commençant par la saisie en premier", () => {
    expect(filterOptions(cities, "")).toHaveLength(5);
    const o = [{ value: "a", label: "Data Science" }, { value: "b", label: "Big Data" }];
    expect(filterOptions(o, "data").map((x) => x.value)).toEqual(["a", "b"]);
  });
  it("recherche aussi dans les précisions et mots-clés (sigle, ville)", () => {
    const inst = [{ value: "ensias", label: "ENSIAS · École Nationale Supérieure d'Informatique", hint: "Rabat", keywords: null }];
    expect(filterOptions(inst, "ecole rabat")).toHaveLength(1);
    expect(filterOptions(inst, "informatique casablanca")).toHaveLength(0);
  });
});

describe("missions en liste ajoutable", () => {
  const allowed = new Set(["build_pipelines", "develop_code"]);
  it("ajout un par un, sans doublon, seulement depuis le référentiel ; suppression", () => {
    let l = addItem([], "build_pipelines", allowed);
    l = addItem(l, "build_pipelines", allowed);
    l = addItem(l, "inventee", allowed);
    l = addItem(l, "develop_code", allowed);
    expect(l).toEqual(["build_pipelines", "develop_code"]);
    expect(removeItem(l, "build_pipelines")).toEqual(["develop_code"]);
  });
  it("Entrée : correspondance exacte du libellé, sinon première suggestion", () => {
    const opts = [{ value: "build_pipelines", label: "Construire des pipelines" }, { value: "clean_data", label: "Nettoyer les données" }];
    expect(resolveTyped(opts, "nettoyer les donnees")?.value).toBe("clean_data");
    expect(resolveTyped(opts, "pipe")?.value).toBe("build_pipelines");
    expect(resolveTyped(opts, "")).toBeNull();
  });
  it("compatibilité serveur : champs cachés répétés lus comme une liste par les schémas existants", () => {
    const fd = new FormData();
    for (const m of ["build_pipelines", "develop_code"]) fd.append("missions", m);
    const missions = fd.getAll("missions").map(String);
    expect(experienceSchema.safeParse({ company_name: "OCP", position_type: "stage", start_date: null, end_date: null, missions }).success).toBe(true);
    expect(projectSchema.safeParse({ name: "P", is_team_project: false, declared_tasks: missions, declared_skills: [] }).success).toBe(true);
  });
  it("brouillon : les champs cachés ne polluent pas le brouillon du formulaire (persistés à part)", () => {
    expect(serializeEntries([{ name: "missions", type: "hidden", value: "x" }, { name: "position", type: "text", value: "Dev" }])).toEqual({ position: "Dev" });
  });
});

describe("outils pertinents non plafonnés", () => {
  const rules = (related?: string[]): OfferRules => ({
    weights: { projects: 100, certifications: 0, experiences: 0 },
    projects: { requiredTools: [{ skill_id: "py", points: 3 }], desiredTools: [{ skill_id: "docker", points: 1 }], tasks: [], reliability: [], ...(related ? { relatedTools: related } : {}) },
    certifications: { categories: [], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
    experiences: { duration: null, missions: [], positionTypes: [], sectors: [] },
  });
  const extra = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
  const cand = (n: number, ev: "proven" | "declared" = "proven"): Candidate => ({
    projects: [{ id: "p", name: "P", publicRepo: false, pushedAt: null, commits: 0, isTeam: false, roleText: null, tasks: [],
      skills: [{ skill_id: "py", evidence: "proven" }, ...extra.slice(0, n).map((s) => ({ skill_id: s, evidence: ev }))] }],
    certifications: [], experiences: [],
  });
  it("chaque outil pertinent supplémentaire rapporte encore des points (cumul progressif)", () => {
    const pts = [0, 1, 2, 4, 9].map((n) => scoreCandidate(rules(extra), cand(n), cfg).points.projects.obtained);
    for (let i = 1; i < pts.length; i++) expect(pts[i]).toBeGreaterThan(pts[i - 1]);
    expect(pts[4] - 3).toBeCloseTo(RELATED_TOOLS_PARAMS.unitPoints * 3, 9); // √9 = 3
  });
  it("échelle cohérente : score ≤ 100 ; un outil déjà listé n'est pas compté deux fois", () => {
    const r = scoreCandidate(rules([...extra, "py", "docker"]), cand(9), cfg);
    expect(r.total).toBeLessThanOrEqual(100);
    expect(r.breakdown.find((b) => b.criterion === "related_tool")?.reason).toContain("9 outil(s)");
  });
  it("sans outil pertinent ou sans liste : comportement historique inchangé", () => {
    expect(scoreCandidate(rules(extra), cand(0), cfg).total).toBe(scoreCandidate(rules(), cand(0), cfg).total);
    expect(scoreCandidate(rules(), cand(5), cfg).total).toBe(scoreCandidate(rules(), cand(0), cfg).total);
  });
  it("indice de preuve : outils pertinents seulement déclarés comptent comme non vérifiés", () => {
    expect(scoreCandidate(rules(extra), cand(4, "declared"), cfg).trust_score!).toBeLessThan(scoreCandidate(rules(extra), cand(4), cfg).trust_score!);
  });
});

describe("pourcentages par catégorie", () => {
  const all = { projects: true, certifications: true, experiences: true };
  it("total en temps réel et ajustement explicite à 100 %", () => {
    expect(weightsTotal({ projects: 50, certifications: 50, experiences: 50 })).toBe(150);
    expect(normalizeWeights({ projects: 50, certifications: 50, experiences: 50 }, all)).toEqual({ projects: 34, certifications: 33, experiences: 33 });
    expect(normalizeWeights({ projects: 45, certifications: 35, experiences: 20 }, all)).toEqual({ projects: 45, certifications: 35, experiences: 20 });
  });
  it("catégorie sans critère forcée à 0 ; tout à 0 => parts égales", () => {
    expect(normalizeWeights({ projects: 30, certifications: 30, experiences: 10 }, { ...all, certifications: false })).toEqual({ projects: 75, certifications: 0, experiences: 25 });
    expect(normalizeWeights({ projects: 0, certifications: 0, experiences: 0 }, all)).toEqual({ projects: 34, certifications: 33, experiences: 33 });
    const r = normalizeWeights({ projects: 1, certifications: 1, experiences: 1 }, { projects: true, certifications: false, experiences: false });
    expect(weightsTotal(r)).toBe(100);
  });
});
