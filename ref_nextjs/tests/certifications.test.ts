import { describe, expect, it } from "vitest";
import { mapEvaluation, mapLevelHint, mapMegaCatalog, mapMegaCategory } from "@/lib/certifications/catalog-import";
import { buildCertIndex, matchCertification, normalizeCertName, splitCertCode } from "@/lib/certifications/match";
import { defaultTier } from "@/lib/certifications/tier";
import { certificationInputSchema } from "@/lib/certifications/service";
import { classifyCertification, classificationInput } from "@/lib/llm/classifyCertification";
import { createLlmClient, type LlmClient } from "@/lib/llm/client";
import { extractJson, memoryCache } from "@/lib/llm/run";
import { newReport } from "@/lib/import/report";
import { findFile, readCsv } from "@/lib/import/run";

const megaFile = findFile(["data", "seed_data"], ["catalogue_it_certifications_mega.csv"]);

describe("catalogue (fichier mega réel)", () => {
  it.skipIf(!megaFile)("mappe les 412 certifications sans erreur, vers les 12 catégories", () => {
    const r = newReport("c", megaFile);
    const b = mapMegaCatalog(readCsv(megaFile!), new Map([["kubernetes", "custom:kubernetes"]]), r);
    expect(r.errors).toBe(0);
    expect(b.certs).toHaveLength(412);
    expect(new Set(b.certs.map((c) => c.cert_id)).size).toBe(412);
    const ids = new Set(["software_development", "data", "ai_ml", "cloud", "devops_platform", "systems_infrastructure",
      "networks_telecom", "cybersecurity", "it_management_governance", "business_systems", "finance_audit_risk", "languages"]);
    expect(b.certs.every((c) => ids.has(c.category_id))).toBe(true);
    expect(b.certs.every((c) => b.issuers.some((i) => i.issuer_id === c.issuer_id))).toBe(true);
  });

  it.skipIf(!megaFile)("AWS Certified Cloud Practitioner : cloud, fondamental, code CLF-C02, AWS émetteur de référence cloud", () => {
    const b = mapMegaCatalog(readCsv(megaFile!), new Map(), newReport("c", null));
    const aws = b.certs.find((c) => c.name.startsWith("AWS Certified Cloud Practitioner"))!;
    expect(aws.category_id).toBe("cloud");
    expect(aws.level).toBe("fondamental");
    expect(aws.code).toBe("CLF-C02");
    expect(aws.exam_type).toBe("proctored_exam");
    expect(b.issuers.find((i) => i.issuer_id === aws.issuer_id)?.top_for_categories).toContain("cloud");
    expect(b.aliases.map((a) => a.alias)).toContain("AWS Certified Cloud Practitioner");

    const index = buildCertIndex(b.certs.map((c) => ({ ...c, aliases: b.aliases.filter((a) => a.cert_id === c.cert_id).map((a) => a.alias) })));
    expect(matchCertification("AWS Certified Cloud Practitioner", index)).toBe(aws.cert_id);
    expect(matchCertification("aws certified cloud practitioner (clf-c02)", index)).toBe(aws.cert_id);
    expect(matchCertification("CLF-C02", index)).toBe(aws.cert_id);
    expect(matchCertification("Certification Inventée XYZ", index)).toBeNull();
  });

  it("mappings de catégorie, niveau et type d'examen", () => {
    expect(mapMegaCategory("Systems & Networking", "Routing & Switching", "CCNA").id).toBe("networks_telecom");
    expect(mapMegaCategory("Systems & Networking", "Linux", "RHCSA").id).toBe("systems_infrastructure");
    expect(mapMegaCategory("Embedded & IoT", "", "x").ambiguous).toBe(true);
    expect(mapLevelHint("Foundational")).toBe("fondamental");
    expect(mapLevelHint("Associate/Pro")).toBe("associate");
    expect(mapLevelHint("Student Expert")).toBe("fondamental");
    expect(mapLevelHint("Specialty")).toBe("specialite");
    expect(mapEvaluation("Examen surveillé", "Certified Kubernetes Administrator (CKA)")).toBe("lab_practical");
    expect(mapEvaluation("Cours seul", "x")).toBe("course_only");
  });

  it("code et normalisation", () => {
    expect(splitCertCode("Microsoft Azure Data Fundamentals (DP-900)")).toEqual({ base: "Microsoft Azure Data Fundamentals", code: "DP-900" });
    expect(splitCertCode("Google Data Analytics (Coursera)").code).toBeNull();
    expect(normalizeCertName("  Sécurité – Cloud ")).toBe("securite cloud");
  });
});

describe("tier par défaut (section 7.2)", () => {
  const base = { categoryId: "cloud", issuerTopFor: ["cloud"], issuerRecognized: true };
  it("examen d'un émetteur de référence => 1, autre émetteur reconnu => 2", () => {
    expect(defaultTier({ ...base, examType: "proctored_exam" })).toBe(1);
    expect(defaultTier({ ...base, examType: "lab_practical", categoryId: "data" })).toBe(2);
  });
  it("cours => 2 si émetteur fort, sinon 3 ; inconnu => 3", () => {
    expect(defaultTier({ ...base, examType: "course_with_assessment", strongIssuer: true })).toBe(2);
    expect(defaultTier({ ...base, examType: "course_with_assessment" })).toBe(3);
    expect(defaultTier({ ...base, examType: "course_only" })).toBe(3);
    expect(defaultTier({ ...base, examType: "proctored_exam", issuerRecognized: false })).toBe(3);
  });
});

describe("LLM encadré (section 10)", () => {
  const valid = { category_id: "cloud", subcategory: "sécurité cloud", level: "associate", exam_type: "proctored_exam", skills: ["AWS"] };
  const counting = (responses: string[]): LlmClient & { calls: number; prompts: string[] } => {
    const c = {
      name: "fake",
      calls: 0,
      prompts: [] as string[],
      async completeJson(p: { system: string; user: string }) {
        c.prompts.push(p.user);
        return responses[Math.min(c.calls++, responses.length - 1)];
      },
    };
    return c;
  };

  it("critère d'acceptation : deux saisies du même nom => un seul appel (cache)", async () => {
    const client = counting([JSON.stringify(valid)]);
    const cache = memoryCache();
    const a = await classifyCertification({ name: "Certification Inventée XYZ", issuer: "ACME" }, { client, cache });
    const b = await classifyCertification({ name: "  certification inventée xyz ", issuer: "acme" }, { client, cache });
    expect(a.output?.category_id).toBe("cloud");
    expect(b.fromCache).toBe(true);
    expect(client.calls).toBe(1);
  });

  it("sortie invalide : une seule nouvelle tentative, puis repli humain", async () => {
    const client = counting(["pas du json", '{"category_id":"inexistante"}']);
    const r = await classifyCertification({ name: "X", issuer: null }, { client, cache: memoryCache() });
    expect(r.output).toBeNull();
    expect(client.calls).toBe(2);
  });

  it("deuxième tentative valide acceptée", async () => {
    const client = counting(["{}", "```json\n" + JSON.stringify(valid) + "\n```"]);
    const r = await classifyCertification({ name: "Y", issuer: null }, { client, cache: memoryCache() });
    expect(r.output?.level).toBe("associate");
    expect(client.calls).toBe(2);
  });

  it("sans fournisseur configuré : repli humain, aucun appel", async () => {
    expect(createLlmClient({})).toBeNull();
    const r = await classifyCertification({ name: "Z", issuer: null }, { client: null, cache: memoryCache() });
    expect(r.output).toBeNull();
  });

  it("aucune donnée personnelle dans l'entrée envoyée", async () => {
    const client = counting([JSON.stringify(valid)]);
    await classifyCertification({ name: "Cert", issuer: "Org" }, { client, cache: memoryCache() });
    expect(Object.keys(JSON.parse(client.prompts[0]))).toEqual(["name", "issuer", "description"]);
    expect(classificationInput("A", null, null)).toEqual({ name: "a", issuer: "", description: "" });
  });

  it("le schéma refuse les clés en trop", async () => {
    const client = counting([JSON.stringify({ ...valid, score: 99 })]);
    const r = await classifyCertification({ name: "W", issuer: null }, { client, cache: memoryCache() });
    expect(r.output).toBeNull();
  });

  it("extractJson tolère le texte autour", () => {
    expect(extractJson('Voici : {"a":1} merci')).toEqual({ a: 1 });
  });
});

describe("saisie d'une certification", () => {
  const base = { raw_name: "AWS CCP", raw_issuer: null, cert_id: null, obtained_at: null, expires_at: null, verification_url: null, proposed_category_id: null };
  it("lien du badge facultatif en mode test, obligatoire en mode final", () => {
    expect(certificationInputSchema(false).safeParse(base).success).toBe(true);
    expect(certificationInputSchema(true).safeParse(base).success).toBe(false);
    expect(certificationInputSchema(true).safeParse({ ...base, verification_url: "https://www.credly.com/badges/abc" }).success).toBe(true);
  });
  it("refuse http et dates inversées", () => {
    expect(certificationInputSchema(false).safeParse({ ...base, verification_url: "http://x.y/z" }).success).toBe(false);
    expect(certificationInputSchema(false).safeParse({ ...base, obtained_at: "2025-01-02", expires_at: "2024-01-01" }).success).toBe(false);
  });
});
