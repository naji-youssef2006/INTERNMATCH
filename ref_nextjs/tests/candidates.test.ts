import { describe, expect, it } from "vitest";
import { filterCandidates, latestScores, type CandidateRow } from "@/lib/company/candidates";

const row = (o: Partial<CandidateRow>): CandidateRow => ({
  applicationId: "a", studentId: "s", status: "submitted", appliedAt: "2026-01-01", fullName: "X", city: "Rabat",
  institution: "ENSIAS", institutionId: "ensias", certCategories: [], provenSkills: [], breakdown: [], rank: 1, tieBreak: null,
  score: { total: 50, s_projects: 0.5, s_certifications: 0.5, s_experiences: 0.5, computed_at: "2026-01-01", engine_version: "1.0.0" },
  ...o,
});

describe("filtres de la liste classée", () => {
  const rows = [
    row({ applicationId: "1", city: "Rabat", certCategories: ["cloud"], provenSkills: ["custom:python"] }),
    row({ applicationId: "2", city: "Fès", score: { ...row({}).score!, total: 20 }, institutionId: "fst", status: "shortlisted" }),
    row({ applicationId: "3", score: null }),
  ];
  const ids = (f: Parameters<typeof filterCandidates>[1]) => filterCandidates(rows, f).map((r) => r.applicationId);
  it("sans filtre : tout le monde, y compris sans score", () => expect(ids({})).toEqual(["1", "2", "3"]));
  it("score minimum", () => expect(ids({ minScore: 30 })).toEqual(["1"]));
  it("ville et établissement", () => {
    expect(ids({ city: "Fès" })).toEqual(["2"]);
    expect(ids({ institutionId: "fst" })).toEqual(["2"]);
  });
  it("catégorie de certification et outil prouvé", () => {
    expect(ids({ certCategory: "cloud" })).toEqual(["1"]);
    expect(ids({ provenSkill: "custom:python" })).toEqual(["1"]);
  });
  it("statut", () => expect(ids({ status: "shortlisted" })).toEqual(["2"]));
  it("ne modifie pas le rang d'origine", () => expect(filterCandidates(rows, { city: "Fès" })[0].rank).toBe(1));
});

describe("dernier score par candidature", () => {
  it("garde le calcul le plus récent", () => {
    const m = latestScores([
      { application_id: "a", computed_at: "2026-01-01T10:00:00Z", total: 10 },
      { application_id: "a", computed_at: "2026-01-02T10:00:00Z", total: 70 },
      { application_id: "b", computed_at: "2026-01-01T10:00:00Z", total: 5 },
    ]);
    expect(m.get("a")?.total).toBe(70);
    expect(m.size).toBe(2);
  });
});
