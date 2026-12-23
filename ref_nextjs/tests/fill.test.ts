/** Remplissage automatique (chat étudiant, offre dictée), dictée vocale et simulation sans candidature. */
import { describe, expect, it } from "vitest";
import type { PrefillDictionary } from "@/lib/prefill/match";
import { looksLikeProfileStatement, parseProfileMessage } from "@/lib/prefill/chat";
import { looksLikeOfferDescription, parseOfferText } from "@/lib/prefill/offer";
import { appendDictation, FATAL_SPEECH_ERRORS, newFinalText, speechErrorMessage, speechLang } from "@/lib/voice";
import { runConversation } from "@/lib/agent/conversation";
import { cohortSummary, simulateDetailedWith, type WhatIfContext } from "@/lib/whatif";
import { scoreCandidate } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type OfferRules } from "@/lib/scoring/types";

const dict: PrefillDictionary = {
  skills: [
    { skill_id: "custom:python", label: "Python", aliases: [] }, { skill_id: "custom:sql", label: "SQL", aliases: [] },
    { skill_id: "custom:docker", label: "Docker", aliases: [] }, { skill_id: "custom:react", label: "React", aliases: ["ReactJS"] },
    { skill_id: "custom:java", label: "Java", aliases: [] }, { skill_id: "custom:apache-airflow", label: "Apache Airflow", aliases: ["Airflow"] },
  ],
  tasks: ["build_pipelines", "develop_code", "deploy_cloud", "create_dashboards"].map((id) => ({ id, label: id })),
  cities: ["Casablanca", "Rabat", "Autre"],
  institutions: [],
  certs: [{ cert_id: "az-900", name: "Microsoft Certified: Azure Fundamentals (AZ-900)", code: "AZ-900", aliases: ["Azure Fundamentals"] }],
};

describe("chat étudiant -> profil pré-rempli", () => {
  it("compétences, projet nommé avec lien GitHub, certification détenue et objectif", () => {
    const f = parseProfileMessage("Je maîtrise Python et Docker. J'ai développé une application de gestion de stock avec React : github.com/salma/stock. J'ai obtenu l'AZ-900 et je vise un PFE DevOps.", dict)!;
    expect(f.skills.map((s) => s.skill_id)).toEqual(["custom:python", "custom:docker", "custom:react"]);
    expect(f.projects).toHaveLength(1);
    expect(f.projects[0]).toMatchObject({ name: "Application de gestion de stock", source_url: "https://github.com/salma/stock" });
    expect(f.projects[0].skills).toEqual(expect.arrayContaining(["custom:react", "custom:python", "custom:docker"]));
    expect(f.certifications.map((c) => c.cert_id)).toEqual(["az-900"]);
    expect(f.targetRole).toBe("cloud_devops");
  });
  it("compétences seules (sans projet) : extraites, prêtes à rattacher à un projet", () => {
    const f = parseProfileMessage("je connais bien SQL et Airflow", dict)!;
    expect(f.skills.map((s) => s.label)).toEqual(["SQL", "Apache Airflow"]);
    expect(f.projects).toEqual([]);
  });
  it("en anglais", () => {
    const f = parseProfileMessage("I built a dashboard with React and Python", dict)!;
    expect(f.projects[0].name).toBe("Dashboard");
    expect(f.projects[0].skills).toEqual(expect.arrayContaining(["custom:react", "custom:python"]));
  });
  it("une question n'est jamais prise pour une déclaration ; rien d'inventé", () => {
    expect(looksLikeProfileStatement("Quelles certifications pour DevOps ?")).toBe(false);
    expect(parseProfileMessage("Combien de points me rapporte Docker ?", dict)).toBeNull();
    expect(parseProfileMessage("Je maîtrise la cuisine marocaine", dict)).toBeNull(); // aucune compétence connue
    // Certification seulement si l'étudiant dit l'avoir.
    expect(parseProfileMessage("Je maîtrise Python, je veux passer l'AZ-900", dict)!.certifications).toEqual([]);
  });
});

describe("conversation : remplissage automatique", () => {
  const simHref = () => null;
  it("déclaration étudiante : réponse locale immédiate avec le brouillon (aucun appel LLM)", async () => {
    let generated = 0;
    const r = await runConversation({ message: "Je maîtrise Python et Docker", history: [], targetRole: null, audience: "student" }, {
      makeTools: () => { throw new Error("aucun outil attendu"); }, simHref,
      extractProfile: async (m) => parseProfileMessage(m, dict),
      generate: async () => { generated++; return null; },
    });
    expect(r.kind).toBe("profile_fill");
    expect(r.profileFill?.skills.map((s) => s.label)).toEqual(["Python", "Docker"]);
    expect(r.answer.summary).toMatch(/2 compétences/);
    expect(generated).toBe(0);
  });
  it("recruteur : description d'offre dans le chat -> brouillon d'offre", async () => {
    const text = "Nous recrutons un Data Engineer junior en PFE à Casablanca pour six mois, deux postes. Compétences : Python, SQL. Un plus : Docker.";
    const r = await runConversation({ message: text, history: [], targetRole: null, audience: "company" }, {
      simHref, extractOffer: async (m) => (looksLikeOfferDescription(m) ? parseOfferText(m, dict) : null),
    });
    expect(r.kind).toBe("offer_fill");
    expect(r.offerFill).toMatchObject({ title: "Data Engineer junior", city: "Casablanca", duration_months: 6, positions: 2 });
  });
});

describe("offre dictée (texte sans retour à la ligne)", () => {
  const d = parseOfferText("On cherche un développeur Java pour un stage PFE à Rabat de six mois. Il faut maîtriser Java et SQL. Docker serait un plus.", dict);
  it("intitulé extrait de la phrase (accents conservés), nombres en lettres", () => {
    expect(d.title).toBe("Développeur Java");
    expect(d).toMatchObject({ city: "Rabat", duration_months: 6 });
  });
  it("« un plus » ne concerne que sa phrase : indispensables et souhaitables séparés", () => {
    expect(d.required_tools.map((t) => t.label)).toEqual(["SQL", "Java"]);
    expect(d.desired_tools.map((t) => t.label)).toEqual(["Docker"]);
  });
  it("détection d'une description d'offre dans le chat", () => {
    expect(looksLikeOfferDescription("Bonjour, comment ça marche ?")).toBe(false);
    expect(looksLikeOfferDescription("Nous recrutons un stagiaire PFE data à Rabat pour 6 mois, compétences Python et SQL requises.")).toBe(true);
  });
});

describe("dictée vocale", () => {
  it("anti-doublon des résultats cumulés (Chrome Android)", () => {
    expect(newFinalText("", "bonjour")).toBe("bonjour");
    expect(newFinalText("bonjour", "bonjour je cherche")).toBe("je cherche");
    expect(newFinalText("bonjour je cherche", "je cherche")).toBe("");
    expect(newFinalText("bonjour", "un stagiaire")).toBe("un stagiaire");
  });
  it("erreurs : messages clairs ; silence et arrêt volontaire non affichés", () => {
    expect(speechErrorMessage("not-allowed")).toMatch(/Micro bloqué/);
    expect(speechErrorMessage("audio-capture")).toMatch(/Aucun micro/);
    expect(speechErrorMessage("no-speech")).toBeNull();
    expect(speechErrorMessage("aborted")).toBeNull();
    expect(FATAL_SPEECH_ERRORS.has("not-allowed")).toBe(true);
    expect(FATAL_SPEECH_ERRORS.has("no-speech")).toBe(false);
  });
  it("ajout au texte et langue", () => {
    expect(appendDictation("", " Bonjour ")).toBe("Bonjour");
    expect(appendDictation("Bonjour", "je cherche")).toBe("Bonjour je cherche");
    expect(appendDictation("Ligne 1", "ligne 2", "\n")).toBe("Ligne 1\nligne 2");
    expect([speechLang("fr"), speechLang("en"), speechLang(null)]).toEqual(["fr-FR", "en-US", "fr-FR"]);
  });
});

describe("simulation sur une offre sans candidature", () => {
  const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-06-01T00:00:00Z") };
  const rules: OfferRules = {
    labels: { "custom:docker": "Docker" },
    weights: { projects: 100, certifications: 0, experiences: 0 },
    projects: { requiredTools: [{ skill_id: "custom:docker", points: 3 }], desiredTools: [], tasks: [], reliability: [] },
    certifications: { categories: [], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
    experiences: { duration: { over24: 5, from12to24: 3, under12: 1 }, missions: [], positionTypes: [], sectors: [] },
  };
  const candidate = { projects: [], certifications: [], experiences: [] };
  const ctx: WhatIfContext = {
    applicationId: null, offerId: "o1", status: "simulation", rules, candidate, cfg,
    current: scoreCandidate(rules, candidate, cfg), others: [40, 80], shortlistTotals: [],
  };
  it("gain et rang estimé parmi les candidatures existantes, sans candidature", () => {
    const r = simulateDetailedWith(ctx, { certIds: [], projects: [{ name: "K8s", skills: ["custom:docker"], tasks: [], github: true, proofTier: 1 }] }, []);
    expect(r.delta).toBeCloseTo(100, 9);
    expect(r.rankBefore).toBe(3);
    expect(r.rankAfter).toBe(1);
    expect(cohortSummary(ctx).n).toBe(3);
  });
});
