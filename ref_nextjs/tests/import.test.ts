import { describe, expect, it } from "vitest";
import { escoSkillId, normalizeKey, slugify, splitList, toIntOrNull } from "@/lib/import/normalize";
import {
  companyKey, mapCompanies, mapCustomSkills, mapEscoSkills, mapEvidenceRules, mapInstitutions,
} from "@/lib/import/mappers";
import { newReport } from "@/lib/import/report";
import { findFile, readCsv } from "@/lib/import/run";

const DIRS = ["data", "seed_data"];

describe("normalisation", () => {
  it("normalise accents, casse et espaces", () => {
    expect(normalizeKey("  Fès   Médina ")).toBe("fes medina");
  });
  it("slugifie", () => {
    expect(slugify("Node.js")).toBe("node-js");
    expect(slugify("C++")).toBe("cplusplus");
    expect(slugify("C#")).toBe("csharp");
  });
  it("construit l'identifiant ESCO depuis l'URI", () => {
    expect(escoSkillId("http://data.europa.eu/esco/skill/0a1b-2c")).toBe("esco:0a1b-2c");
    expect(escoSkillId("http://data.europa.eu/esco/skill/xyz/")).toBe("esco:xyz");
  });
  it("sépare les alias et supprime les doublons exacts", () => {
    expect(splitList("a | b |  | a")).toEqual(["a", "b"]);
  });
  it("parse les entiers", () => {
    expect(toIntOrNull("11 878")).toBe(11878);
    expect(toIntOrNull("")).toBeNull();
    expect(toIntOrNull("n/a")).toBeNull();
  });
});

describe("compétences", () => {
  const esco = [
    { esco_uri: "http://x/esco/skill/aaa", label: "Python (programmation)", tier: "core", aliases: "Python | python3 | Python", skill_type: "knowledge", description: "" },
    { esco_uri: "http://x/esco/skill/bbb", label: "Comptabilité analytique", tier: "extended", aliases: "", skill_type: "", description: "" },
    { esco_uri: "http://x/esco/skill/aaa", label: "Python (programmation)", tier: "core", aliases: "", skill_type: "", description: "" },
  ];

  it("n'importe que tier=core et dédoublonne", () => {
    const r = newReport("t", null);
    const { skills, aliases } = mapEscoSkills(esco, r);
    expect(skills.map((s) => s.skill_id)).toEqual(["esco:aaa"]);
    expect(aliases.map((a) => a.alias)).toEqual(["Python", "python3"]);
    expect(r.skipped).toBe(2);
  });

  it("fusionne une compétence custom dans son équivalent ESCO au lieu de créer un doublon", () => {
    const r = newReport("t", null);
    const escoByLabel = new Map([[normalizeKey("Python (programmation)"), "esco:aaa"]]);
    const { skills, aliases } = mapCustomSkills(
      [
        { skill_id: "python", label: "Python", category: "software_development", kind: "language", aliases: "py", esco_equivalent_label: "Python (programmation)" },
        { skill_id: "docker", label: "Docker", category: "devops_platform", kind: "tool", aliases: "docker engine", esco_equivalent_label: "" },
        { skill_id: "x", label: "X", category: "Data & Artificial Intelligence", kind: "", aliases: "", esco_equivalent_label: "" },
      ],
      escoByLabel,
      r,
    );
    expect(skills.map((s) => s.skill_id)).toEqual(["custom:docker"]);
    expect(aliases).toContainEqual({ skill_id: "esco:aaa", alias: "Python", lang: "fr" });
    expect(aliases).toContainEqual({ skill_id: "esco:aaa", alias: "py", lang: "fr" });
    expect(r.errors).toBe(1); // ancienne catégorie (6 groupes) refusée
  });

  it("signale les règles de preuve dont la compétence est inconnue", () => {
    const r = newReport("t", null);
    const out = mapEvidenceRules(
      [
        { skill_label: "Python", signal_type: "language", pattern: "Python", strength: "1" },
        { skill_label: "Inconnue", signal_type: "file", pattern: "x", strength: "1" },
        { skill_label: "Python", signal_type: "bogus", pattern: "x", strength: "1" },
      ],
      new Map([["python", "esco:aaa"]]),
      r,
    );
    expect(out).toEqual([{ skill_id: "esco:aaa", signal_type: "language", pattern: "Python", strength: 1 }]);
    expect(r.errors).toBe(2);
  });

  it("le fichier de règles de preuve d'amorçage contient au moins 40 règles valides", () => {
    const rows = readCsv("supabase/seed/skill_evidence_rules.csv");
    expect(rows.length).toBeGreaterThanOrEqual(40);
    const any = new Map(rows.map((x) => [normalizeKey(x.skill_label), "id"]));
    const r = newReport("t", null);
    mapEvidenceRules(rows, any, r);
    expect(r.errors).toBe(0);
  });
});

describe("établissements (fichier réel)", () => {
  const file = findFile(DIRS, ["etablissements_maroc.csv"]);
  it.skipIf(!file)("importe 399 établissements sans erreur, puis 0 au second passage", () => {
    const rows = readCsv(file!);
    const r1 = newReport("i", file);
    const first = mapInstitutions(rows, new Set(), r1);
    expect(r1.errors).toBe(0);
    expect(first.length).toBe(399);
    expect(new Set(first.map((x) => x.etablissement_id)).size).toBe(first.length);

    const r2 = newReport("i", file);
    const second = mapInstitutions(rows, new Set(first.map((x) => x.etablissement_id)), r2);
    expect(second.length).toBe(0);
    expect(r2.skipped).toBe(rows.length);
  });
});

describe("entreprises (fichier réel)", () => {
  const file = findFile(DIRS, ["entreprises_maroc_brut.csv"]);
  it.skipIf(!file)("importe sans doublon, non vérifiées, idempotent", () => {
    const rows = readCsv(file!);
    const r1 = newReport("c", file);
    const first = mapCompanies(rows, new Set(), r1);
    expect(first.length + r1.skipped + r1.errors).toBe(rows.length);
    expect(new Set(first.map((c) => companyKey(c.name, c.city))).size).toBe(first.length);
    expect(first.every((c) => c.verified_by_admin === false && c.source === "feismo_2019")).toBe(true);

    const r2 = newReport("c", file);
    const second = mapCompanies(rows, new Set(first.map((c) => companyKey(c.name, c.city))), r2);
    expect(second.length).toBe(0);
  });

  it("dédoublonne malgré la casse et les accents", () => {
    const r = newReport("c", null);
    const out = mapCompanies(
      [
        { entreprise: "Société Générale", ville: "Casablanca" },
        { entreprise: "SOCIETE GENERALE", ville: "casablanca" },
        { entreprise: "Societe Generale", ville: "Rabat" },
      ],
      new Set(),
      r,
    );
    expect(out.length).toBe(2);
    expect(r.skipped).toBe(1);
  });
});
