import { describe, expect, it } from "vitest";
import { projectProofTier, PROOF_TIER_CONFIDENCE } from "@/lib/scoring/proof";
import { scoreCandidate } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules } from "@/lib/scoring/types";
import { canApply, computeCompleteness } from "@/lib/profile/completeness";
import { projectSchema } from "@/lib/profile/schemas";
import { draftToRestore, planApply, serializeEntries, type FieldEntry } from "@/lib/draft";
import { parseOfferText, offerDraftSchema } from "@/lib/prefill/offer";
import { parseCvText } from "@/lib/prefill/cv";
import type { PrefillDictionary } from "@/lib/prefill/match";

const testCfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-12-01T00:00:00Z") };
const prodCfg = { ...testCfg, verificationEnabled: true };
const rules: OfferRules = {
  weights: { projects: 60, certifications: 20, experiences: 20 },
  projects: { requiredTools: [{ skill_id: "py", points: 3 }], desiredTools: [], tasks: [], reliability: [] },
  certifications: { categories: ["data"], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
  experiences: { duration: { over24: 5, from12to24: 3, under12: 1 }, missions: [], positionTypes: [], sectors: [] },
};
const privateProject = (proof: Parameters<typeof projectProofTier>[0]): Candidate => {
  const p = projectProofTier(proof);
  return {
    projects: [{ id: "p", name: "Projet privé", publicRepo: false, pushedAt: null, commits: 0, isTeam: false, roleText: null, proofTier: p.tier,
      skills: [{ skill_id: "py", evidence: p.tier === 1 ? "proven" : p.tier === 2 ? "link" : "declared", confidence: p.confidence }], tasks: [] }],
    certifications: [], experiences: [],
  };
};

describe("niveaux de preuve des projets privés", () => {
  const arch = "Front Next.js, API FastAPI, PostgreSQL managé, file Redis, déploiement Docker sur VPS, supervision Grafana.";
  it("niveau 1 : dépôt vérifié, démo déployée ou attestation", () => {
    expect(projectProofTier({ repo_status: "ok" }).tier).toBe(1);
    expect(projectProofTier({ demo_url: "https://app.exemple.ma" }).tier).toBe(1);
    expect(projectProofTier({ attestation_ref: "Attestation M. Alami, CTO, OCP" }).tier).toBe(1);
  });
  it("niveau 2 : vidéo + architecture ; niveau 3 : lien ou description partielle ; niveau 4 : texte", () => {
    expect(projectProofTier({ video_url: "https://youtu.be/x", architecture: arch })).toMatchObject({ tier: 2, confidence: 0.75 });
    expect(projectProofTier({ video_url: "https://youtu.be/x" })).toMatchObject({ tier: 3, confidence: 0.45 });
    expect(projectProofTier({ repo_status: "unreachable", source_url: "https://gitlab.com/a/b" }).tier).toBe(3);
    expect(projectProofTier({})).toMatchObject({ tier: 4, confidence: 0.2 });
  });
  it("indice de preuve : démo déployée 100 %, vidéo + architecture 75 %, texte 20 %", () => {
    expect(scoreCandidate(rules, privateProject({ demo_url: "https://x.ma" }), testCfg).trust_score).toBe(100);
    expect(scoreCandidate(rules, privateProject({ video_url: "https://v", architecture: arch }), testCfg).trust_score).toBeCloseTo(75, 9);
    expect(scoreCandidate(rules, privateProject({}), testCfg).trust_score).toBeCloseTo(20, 9);
  });
  it("mode test : même score brut quel que soit le niveau ; mode final : multiplicateur = confiance", () => {
    expect(scoreCandidate(rules, privateProject({}), testCfg).total).toBe(scoreCandidate(rules, privateProject({ demo_url: "https://x" }), testCfg).total);
    const pts = (c: Candidate) => scoreCandidate(rules, c, prodCfg).points.projects.obtained;
    expect(pts(privateProject({ attestation_ref: "Attestation encadrant ENSIAS" }))).toBe(3);
    expect(pts(privateProject({ video_url: "https://v", architecture: arch }))).toBeCloseTo(3 * PROOF_TIER_CONFIDENCE[2], 9);
    expect(pts(privateProject({}))).toBeCloseTo(3 * PROOF_TIER_CONFIDENCE[4], 9);
  });
  it("formulaire : projet privé avec démo accepté ; URL non http refusée", () => {
    const base = { name: "P", is_team_project: false, declared_tasks: [], declared_skills: [] };
    expect(projectSchema.safeParse({ ...base, demo_url: "https://app.ma", architecture: arch }).success).toBe(true);
    expect(projectSchema.safeParse({ ...base, demo_url: "javascript:alert(1)" }).success).toBe(false);
  });
});

describe("certifications optionnelles", () => {
  const profile = { full_name: "A B", email: "a@b.ma", city: "Rabat", institution_id: "x", study_level: "Master", certificationsCount: 0, experiencesCount: 0 };
  it("profil sans certification : peut postuler, complétude non bloquante", () => {
    expect(canApply({ ...profile, projects: [{}] })).toBe(true);
    expect(computeCompleteness({ ...profile, projects: [{}] })).toBeGreaterThan(0);
  });
  it("0 certification : 0 point sur la catégorie, aucun échec de calcul", () => {
    const r = scoreCandidate(rules, privateProject({ demo_url: "https://x" }), testCfg);
    expect(r.points.certifications.obtained).toBe(0);
    expect(r.s_certifications).toBe(0);
    expect(r.total).toBe(60);
  });
});

describe("conservation des saisies (brouillons)", () => {
  const entries: FieldEntry[] = [
    { name: "title", type: "text", value: "Data Engineer" }, { name: "city", type: "select-one", value: "Rabat" },
    { name: "tasks", type: "checkbox", value: "a", checked: true }, { name: "tasks", type: "checkbox", value: "b", checked: false },
    { name: "profile_mode", type: "radio", value: "standard", checked: false }, { name: "profile_mode", type: "radio", value: "balanced", checked: true },
    { name: "offer_id", type: "hidden", value: "secret" }, { name: "q", type: "search", value: "py" },
  ];
  const saved = serializeEntries(entries);
  it("sérialise sans champs cachés ni recherche", () => {
    expect(saved).toEqual({ title: "Data Engineer", city: "Rabat", tasks: ["a"], profile_mode: "balanced" });
  });
  it("après erreur et réinitialisation du formulaire, toutes les valeurs sont rétablies", () => {
    const reset = entries.map((e) => ({ ...e, value: e.type === "checkbox" || e.type === "radio" || e.type === "hidden" ? e.value : "", checked: e.type === "radio" ? e.value === "standard" : false }));
    const plan = planApply(reset, draftToRestore({ hasError: true, pending: saved, local: null }).values!);
    const after = reset.map((e, i) => {
      const s = plan.find((p) => p.index === i);
      if (!s) return e;
      return s.kind === "toggle" ? { ...e, checked: e.type === "radio" ? true : !e.checked } : { ...e, value: s.value! };
    }).map((e) => (e.type === "radio" && e.value === "standard" && after_radio(plan, reset) ? { ...e, checked: false } : e));
    expect(serializeEntries(after)).toEqual(saved);
  });
  it("succès précédent : brouillon effacé ; rafraîchissement : brouillon local restauré", () => {
    expect(draftToRestore({ hasError: false, pending: saved, local: saved })).toMatchObject({ values: null, clear: true });
    expect(draftToRestore({ hasError: false, pending: null, local: saved })).toMatchObject({ values: saved, notice: true });
    expect(draftToRestore({ hasError: false, pending: null, local: { title: "" } }).values).toBeNull();
  });
});
/** Cliquer une radio décoche les autres du même groupe. */
function after_radio(plan: { index: number; kind: string }[], entries: FieldEntry[]) {
  return plan.some((p) => p.kind === "toggle" && entries[p.index].type === "radio");
}

const dict: PrefillDictionary = {
  skills: [
    { skill_id: "custom:python", label: "Python", aliases: ["python3"] }, { skill_id: "custom:sql", label: "SQL", aliases: [] },
    { skill_id: "custom:docker", label: "Docker", aliases: [] }, { skill_id: "custom:apache-airflow", label: "Apache Airflow", aliases: ["Airflow"] },
    { skill_id: "custom:vue-js", label: "Vue.js", aliases: ["Vue"] }, { skill_id: "custom:react", label: "React", aliases: [] },
  ],
  tasks: ["build_pipelines", "clean_data", "develop_code", "create_dashboards", "test_qa", "deploy_cloud"].map((id) => ({ id, label: id })),
  cities: ["Casablanca", "Rabat", "Fès", "Autre"],
  institutions: [{ id: "ensias", nom: "École Nationale Supérieure d'Informatique et d'Analyse des Systèmes", abreviation: "ENSIAS" }],
  certs: [
    { cert_id: "az-900", name: "Microsoft Certified: Azure Fundamentals (AZ-900)", code: "AZ-900", aliases: ["Azure Fundamentals"] },
    { cert_id: "aws-ccp", name: "AWS Certified Cloud Practitioner (CLF-C02)", code: "CLF-C02", aliases: [] },
  ],
};

describe("remplissage intelligent RH", () => {
  const text = `Intitulé : Data Engineer junior (PFE)
Entreprise basée à Casablanca, stage de 6 mois, 2 postes.
Missions : construire des pipelines ETL, nettoyer les données, en vue de la mise en production.
Compétences requises : Python, SQL.
Un plus : Docker, Airflow.
Profil polyvalent. Une certification cloud serait appréciée.`;
  const d = parseOfferText(text, dict);
  it("extrait titre, ville, durée, postes, domaine et stratégie", () => {
    expect(d).toMatchObject({ title: "Data Engineer junior (PFE)", city: "Casablanca", duration_months: 6, positions: 2, domain_category_id: "data", profile_mode: "balanced" });
  });
  it("outils indispensables / souhaitables, tâches et pondérations suggérées (somme 100)", () => {
    expect(d.required_tools.map((t) => t.skill_id)).toEqual(["custom:python", "custom:sql"]);
    expect(d.desired_tools.map((t) => t.skill_id)).toEqual(["custom:docker", "custom:apache-airflow"]);
    expect(d.tasks).toEqual(expect.arrayContaining(["build_pipelines", "clean_data", "deploy_cloud"]));
    expect(d.cert_categories.length).toBeGreaterThan(0);
    expect(d.weights.projects + d.weights.certifications + d.weights.experiences).toBe(100);
  });
  it("pas de faux positif sur un mot courant (« en vue de » n'est pas Vue.js)", () => {
    expect([...d.required_tools, ...d.desired_tools].map((t) => t.skill_id)).not.toContain("custom:vue-js");
  });
  it("schéma strict : une clé inattendue est refusée", () => {
    expect(offerDraftSchema.safeParse({ ...d, score: 10 }).success).toBe(false);
  });
});

describe("pré-remplissage étudiant (CV)", () => {
  const cv = `Salma Bennani
salma.bennani@exemple.ma · 06 12 34 56 78 · Rabat
github.com/salmab

FORMATION
Cycle ingénieur, filière data science, ENSIAS 2022 - 2027

EXPÉRIENCES
Stagiaire Data Engineer - OCP 06/2025 - 08/2025
Construction de pipelines Airflow et nettoyage des données.

PROJETS
• Plateforme ETL : ingestion temps réel en Python et Docker https://github.com/salmab/etl
• Dashboard ventes React https://ventes-demo.exemple.ma

CERTIFICATIONS
Microsoft Certified: Azure Fundamentals (AZ-900) - 2025`;
  const d = parseCvText(cv, dict, new Date("2026-12-01T00:00:00Z"));
  it("identité et formation", () => {
    expect(d.identity).toMatchObject({ full_name: "Salma Bennani", email: "salma.bennani@exemple.ma", phone: "+212612345678", city: "Rabat", github_username: "salmab" });
    expect(d.education).toMatchObject({ study_level: "Cycle ingénieur", institution_id: "ensias", graduation_year: 2027 });
    expect(d.education.field).toContain("data science");
  });
  it("expériences avec dates, type et missions", () => {
    expect(d.experiences).toHaveLength(1);
    expect(d.experiences[0]).toMatchObject({ company_name: "OCP", position_type: "stage", start_date: "2025-06-01", end_date: "2025-08-01" });
    expect(d.experiences[0].missions).toEqual(expect.arrayContaining(["build_pipelines", "clean_data"]));
  });
  it("projets avec liens et technologies, certification reconnue au catalogue", () => {
    expect(d.projects).toHaveLength(2);
    expect(d.projects[0]).toMatchObject({ name: "Plateforme ETL", source_url: "https://github.com/salmab/etl" });
    expect(d.projects[0].skills).toEqual(expect.arrayContaining(["custom:python", "custom:docker"]));
    expect(d.projects[1].demo_url).toBe("https://ventes-demo.exemple.ma");
    expect(d.certifications.map((c) => c.cert_id)).toEqual(["az-900"]);
  });
  it("liste des éléments manquants (dont la disponibilité)", () => {
    expect(d.missing).toContain("Disponibilité (date de début possible du PFE)");
    const bare = parseCvText("Jean Dupont\nJe cherche un PFE en développement web.", dict);
    expect(bare.missing.some((m) => m.includes("indice de preuve"))).toBe(true);
    expect(bare.certifications).toEqual([]);
  });
});
