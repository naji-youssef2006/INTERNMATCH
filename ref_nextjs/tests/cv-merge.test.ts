/** Import de CV incrémental : fusion sans écrasement, certifications hors catalogue, champs « incomplet ». */
import { describe, expect, it } from "vitest";
import type { PrefillDictionary } from "@/lib/prefill/match";
import { parseCvText } from "@/lib/prefill/cv";
import { parseProfileMessage } from "@/lib/prefill/chat";
import { certificationGaps, cvDraftFromFill, experienceGaps, identityGaps, mergeCvDrafts, projectGaps } from "@/lib/prefill/cv-merge";

const dict: PrefillDictionary = {
  skills: [{ skill_id: "custom:python", label: "Python", aliases: [] }, { skill_id: "custom:docker", label: "Docker", aliases: [] }, { skill_id: "custom:react", label: "React", aliases: [] }],
  tasks: ["build_pipelines", "develop_code"].map((id) => ({ id, label: id })),
  cities: ["Rabat", "Casablanca", "Autre"],
  institutions: [],
  certs: [{ cert_id: "az-900", name: "Microsoft Certified: Azure Fundamentals (AZ-900)", code: "AZ-900", aliases: [] }],
};
const cv = `Salma Bennani
salma@exemple.ma · Rabat
PROJETS
• Plateforme ETL en Python https://github.com/salma/etl
EXPÉRIENCES
Stagiaire data - OCP 06/2025 - 08/2025
CERTIFICATIONS
Scrum Master PSM I - 2024`;
// Comme le serveur : extraction CV + phrases de conversation, fusionnées.
const analyze = (text: string) => {
  const d = parseCvText(text, dict);
  const f = parseProfileMessage(text, dict);
  return f ? mergeCvDrafts(d, cvDraftFromFill(f)) : d;
};

describe("analyse du CV", () => {
  const d = analyze(cv);
  it("remplit ce qui a été trouvé ; certification hors catalogue conservée (jamais perdue)", () => {
    expect(d.identity).toMatchObject({ full_name: "Salma Bennani", email: "salma@exemple.ma", city: "Rabat" });
    expect(d.projects[0]).toMatchObject({ name: "Plateforme ETL en Python", source_url: "https://github.com/salma/etl" });
    expect(d.other_certifications).toEqual(["Scrum Master PSM I"]);
    expect(d.certifications).toEqual([]);
  });
  it("champs incomplets signalés, par nom de champ du formulaire", () => {
    expect(identityGaps(d)).toEqual(expect.arrayContaining(["phone", "study_level", "institution_id"]));
    expect(identityGaps(d)).not.toContain("email");
    expect(projectGaps(d.projects[0])).toEqual(["description"].filter((g) => !d.projects[0].description));
    expect(experienceGaps({ company_name: "À préciser", position: null, position_type: null, start_date: null, end_date: null, missions: [] }))
      .toEqual(["company_name", "position", "position_type", "start_date", "missions"]);
    expect(certificationGaps(true)).toEqual(["obtained_at", "verification_url"]);
    expect(certificationGaps(false)).toEqual(["raw_issuer", "obtained_at", "verification_url"]);
  });
});

describe("ajout incrémental", () => {
  const first = analyze(cv);
  it("« j'ai aussi une certif AZ-900 » s'ajoute sans rien écraser", () => {
    const merged = mergeCvDrafts(first, analyze("j'ai aussi une certif AZ-900"));
    expect(merged.certifications.map((c) => c.cert_id)).toEqual(["az-900"]);
    expect(merged.other_certifications).toEqual(["Scrum Master PSM I"]);
    expect(merged.identity.full_name).toBe("Salma Bennani");
    expect(merged.projects).toHaveLength(first.projects.length);
    expect(merged.experiences).toHaveLength(first.experiences.length);
  });
  it("certification hors catalogue citée en conversation : ajoutée en saisie libre", () => {
    const merged = mergeCvDrafts(first, analyze("J'ai aussi obtenu la certification ITIL 4 Foundation."));
    expect(merged.other_certifications).toEqual(["Scrum Master PSM I", "ITIL 4 Foundation"]);
  });
  it("nouveau projet ajouté ; même projet complété (outils, lien) au lieu d'être dupliqué", () => {
    const withNew = mergeCvDrafts(first, analyze("J'ai aussi développé une application de quiz avec React."));
    expect(withNew.projects.map((p) => p.name)).toEqual(["Plateforme ETL en Python", "Application de quiz"]);
    const same = mergeCvDrafts(withNew, { ...cvDraftFromFill({ skills: [], projects: [{ name: "application de quiz", description: null, source_url: "https://github.com/salma/quiz", demo_url: null, skills: ["custom:docker"], tasks: [] }], certifications: [], otherCertifications: [], targetRole: null }) });
    expect(same.projects).toHaveLength(2);
    expect(same.projects[1]).toMatchObject({ source_url: "https://github.com/salma/quiz" });
    expect(same.projects[1].skills).toEqual(expect.arrayContaining(["custom:react", "custom:docker"]));
  });
  it("une valeur déjà trouvée n'est jamais remplacée ; un champ vide est comblé", () => {
    const merged = mergeCvDrafts(first, analyze("Autre Nom\nmon numéro : 06 12 34 56 78\nautre@exemple.ma"));
    expect(merged.identity.email).toBe("salma@exemple.ma");
    expect(merged.identity.phone).toBe("+212612345678");
  });
  it("ancien brouillon sans certifications libres : fusion sans erreur", () => {
    const legacy = { ...first } as Partial<typeof first>;
    delete legacy.other_certifications;
    expect(mergeCvDrafts(legacy as typeof first, analyze("j'ai aussi une certif AZ-900")).other_certifications).toEqual([]);
  });
});
