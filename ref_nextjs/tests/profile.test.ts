import { describe, expect, it } from "vitest";
import { canApply, computeCompleteness, durationMonths, isStep1Complete } from "@/lib/profile/completeness";
import { experienceSchema, projectSchema, step1Schema } from "@/lib/profile/schemas";
import { compareInstitutions, visibleTypes } from "@/lib/profile/institutions";
import { checkRateLimit, resetRateLimits } from "@/lib/rate-limit";

const step1 = {
  full_name: "Sara B.", email: "s@x.ma", city: "Rabat", institution_id: "ensias", study_level: "Cycle ingénieur",
};

describe("complétude", () => {
  it("0 % pour un profil vide, 100 % pour un profil complet", () => {
    expect(computeCompleteness({ projects: [], certificationsCount: 0, experiencesCount: 0 })).toBe(0);
    expect(
      computeCompleteness({ ...step1, projects: [{ source_url: "https://github.com/a/b" }], certificationsCount: 1, experiencesCount: 1 }),
    ).toBe(100);
  });
  it("l'étape 1 accepte la saisie libre de l'établissement", () => {
    expect(isStep1Complete({ ...step1, institution_id: null, institution_free_text: "École X", projects: [], certificationsCount: 0, experiencesCount: 0 })).toBe(true);
  });
  it("postuler : étape 1 + au moins un projet ou une certification", () => {
    const base = { ...step1, projects: [], certificationsCount: 0, experiencesCount: 3 };
    expect(canApply(base)).toBe(false);
    expect(canApply({ ...base, certificationsCount: 1 })).toBe(true);
    expect(canApply({ ...base, projects: [{}], full_name: "" })).toBe(false);
  });
});

describe("durée des expériences", () => {
  it("calcule les mois entiers", () => {
    expect(durationMonths("2025-02-01", "2025-05-01")).toBe(3);
    expect(durationMonths("2025-02-15", "2025-05-14")).toBe(2);
    expect(durationMonths("2025-02-01", null, new Date("2026-02-01T00:00:00Z"))).toBe(12);
    expect(durationMonths(null, "2025-01-01")).toBeNull();
  });
});

describe("validation", () => {
  it("étape 1 : téléphone international et établissement requis", () => {
    const ok = step1Schema.safeParse({ ...step1, phone: "+212 6 00 00 00 00", graduation_year: "2026" });
    expect(ok.success && ok.data.phone).toBe("+212600000000");
    expect(step1Schema.safeParse({ ...step1, phone: "0600000000" }).success).toBe(false);
    expect(step1Schema.safeParse({ ...step1, institution_id: "" }).success).toBe(false);
  });
  it("projet : rôle obligatoire en équipe, URL http(s) seulement", () => {
    const base = { name: "P", is_team_project: false, declared_tasks: [], declared_skills: [] };
    expect(projectSchema.safeParse(base).success).toBe(true);
    expect(projectSchema.safeParse({ ...base, is_team_project: true }).success).toBe(false);
    expect(projectSchema.safeParse({ ...base, source_url: "javascript:alert(1)" }).success).toBe(false);
    expect(projectSchema.safeParse({ ...base, source_url: "https://github.com/a/b" }).success).toBe(true);
  });
  it("expérience : dates ordonnées, type contrôlé", () => {
    const base = { company_name: "OCP", position_type: "stage", start_date: "2025-01-01", end_date: "2025-03-01", missions: [] };
    expect(experienceSchema.safeParse(base).success).toBe(true);
    expect(experienceSchema.safeParse({ ...base, end_date: "2024-01-01" }).success).toBe(false);
    expect(experienceSchema.safeParse({ ...base, position_type: "esclave" }).success).toBe(false);
  });
});

describe("établissements à l'inscription", () => {
  const defaults = ["etablissement_universitaire", "ecole_codage"];
  it("affiche bts_public et cpge_* seulement si le niveau correspond", () => {
    expect(visibleTypes(defaults, "Master")("bts_public")).toBe(false);
    expect(visibleTypes(defaults, "BTS")("bts_public")).toBe(true);
    expect(visibleTypes(defaults, "CPGE")("cpge_public")).toBe(true);
    expect(visibleTypes(defaults, "Master")("ecole_codage")).toBe(true);
  });
  it("trie pertinence_it core en premier", () => {
    const list = [
      { nom: "B", pertinence_it: "" }, { nom: "C", pertinence_it: "core" }, { nom: "A", pertinence_it: "related" },
    ].sort(compareInstitutions);
    expect(list.map((x) => x.nom)).toEqual(["C", "A", "B"]);
  });
});

describe("limitation de débit", () => {
  it("bloque au-delà du maximum dans la fenêtre", () => {
    resetRateLimits();
    expect(checkRateLimit("k", 2, 1000, 0)).toBe(true);
    expect(checkRateLimit("k", 2, 1000, 10)).toBe(true);
    expect(checkRateLimit("k", 2, 1000, 20)).toBe(false);
    expect(checkRateLimit("k", 2, 1000, 1500)).toBe(true);
  });
});
