/** IA RH : règles d'extraction (titre, chiffres, outils, domaine), Tool Calling multi-fournisseur, actions sur le formulaire. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidJobTitle, providerOrder, extractionEnabled } from "@/config/ai";
import { callTool, resetCooldowns } from "@/lib/ai/llm";
import { parseOfferText, extractNumbers, TITLE_MISSING } from "@/lib/prefill/offer";
import { extractOfferDraft, FILL_OFFER_TOOL, mergeLlmOffer } from "@/lib/prefill/offer-ai";
import { adviseOffer, applyActionsToDraft, interpretOfferCommand, parseOfferCommand } from "@/lib/agent/offer-actions";
import { runConversation } from "@/lib/agent/conversation";
import type { PrefillDictionary } from "@/lib/prefill/match";

const dict: PrefillDictionary = {
  skills: ["Python", "SQL", "Kafka", "Docker", "Kubernetes", "Spark", "React", "Java", "Power BI"].map((l) => ({ skill_id: `custom:${l.toLowerCase().replace(/\s+/g, "-")}`, label: l, aliases: [] })),
  tasks: [], cities: ["Casablanca", "Rabat", "Autre"], institutions: [], certs: [],
};
beforeEach(() => resetCooldowns());
const ids = (xs: { skill_id: string }[]) => xs.map((x) => x.skill_id.replace("custom:", ""));

describe("règle du titre", () => {
  it("vrais intitulés acceptés", () => {
    for (const t of ["Ingénieur Data & IA", "Stagiaire Développeur Full-Stack", "Data Engineer junior (PFE)", "Analyste Cybersécurité"]) expect(isValidJobTitle(t), t).toBe(true);
  });
  it("durée, nombre, exigence, négation, bout de description : refusés", () => {
    for (const t of ["5 mois", "6", "Il faut maîtriser Python", "non ce n'est pas un titre", "Orienté projets concrets", "Bonne maîtrise de SQL", "Nous recherchons un profil motivé et autonome pour rejoindre notre équipe dynamique."]) {
      expect(isValidJobTitle(t), t).toBe(false);
    }
  });
  it("aucun intitulé identifiable : titre vide et signalé", () => {
    const d = parseOfferText("Orienté projets concrets\nIl faut maîtriser Python et SQL.\nDurée : 5 mois", dict);
    expect(d.title).toBeNull();
    expect(d.warnings).toContain(TITLE_MISSING);
  });
  it("intitulé repéré même s'il n'est pas en première ligne", () => {
    expect(parseOfferText("Orienté projets concrets\nIngénieur Data & IA\nPython requis", dict).title).toBe("Ingénieur Data & IA");
  });
});

describe("règle des chiffres", () => {
  it("durée, postes et expérience distingués des projets, dates et Bac+N", () => {
    expect(extractNumbers("Stage PFE de 5 mois, 2 postes. Bac+5, 3 ans d'expérience, 4 projets réalisés en 2025.")).toEqual({ duration_months: 5, positions: 2, experience_years: 3 });
  });
  it("« 6 mois d'expérience » n'est pas la durée du stage ; nombres en lettres", () => {
    expect(extractNumbers("6 mois d'expérience minimum. Stage de quatre mois pour trois stagiaires.")).toEqual({ duration_months: 4, positions: 3, experience_years: 0 });
  });
  it("« nombre de postes : 3 » ; aucun chiffre pertinent => vide", () => {
    expect(extractNumbers("Nombre de postes : 3").positions).toBe(3);
    expect(extractNumbers("Nous avons livré 12 projets depuis 2019.")).toEqual({ duration_months: null, positions: null, experience_years: null });
  });
});

describe("outils et domaine", () => {
  it("indispensables vs souhaitables, même dans une seule phrase", () => {
    const d = parseOfferText("Ingénieur Data & IA\nPython et SQL requis, Docker serait un plus.\nMaîtrise de Kafka indispensable ; bonus : Power BI.", dict);
    expect(ids(d.required_tools)).toEqual(["python", "sql", "kafka"]);
    expect(ids(d.desired_tools)).toEqual(["docker", "power-bi"]);
  });
  it("Ingénieur Data & IA avec Python/SQL/Kafka + Docker/Kubernetes : pas DevOps", () => {
    const d = parseOfferText("Ingénieur Data & IA\nStack : Python, SQL, Kafka, Docker, Kubernetes.", dict);
    expect(["data", "ai_ml"]).toContain(d.domain_category_id);
  });
  it("un vrai poste DevOps reste DevOps", () => {
    expect(parseOfferText("Stagiaire DevOps\nKubernetes, Terraform, CI/CD requis.", dict).domain_category_id).toBe("devops_platform");
  });
});

describe("fournisseurs : ordre et repli", () => {
  beforeEach(() => resetCooldowns());
  const both = { GROQ_API_KEY: "g", GEMINI_API_KEY: "m" };
  it("Gemini en tête par défaut ; AI_PROVIDER / AI_PROVIDERS ; seuls les fournisseurs configurés ; AI_FALLBACK=off", () => {
    expect(providerOrder(both)).toEqual(["gemini", "groq"]);
    expect(providerOrder({ ...both, AI_PROVIDER: "groq" })).toEqual(["groq", "gemini"]);
    expect(providerOrder({ ...both, MISTRAL_API_KEY: "x", OPENROUTER_API_KEY: "y", AI_PROVIDERS: "openrouter,groq" })).toEqual(["openrouter", "groq", "gemini", "mistral"]);
    expect(providerOrder({ GEMINI_API_KEY: "m", MISTRAL_API_KEY: " " })).toEqual(["gemini"]);
    expect(providerOrder({ ...both, AI_FALLBACK: "off" })).toEqual(["gemini"]);
    expect(providerOrder({})).toEqual([]);
    expect(extractionEnabled({ ...both, AI_EXTRACTION: "off" })).toBe(false);
  });
  const groqOk = (args: unknown) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { tool_calls: [{ function: { name: "fill_offer_form", arguments: JSON.stringify(args) } }] } }] }) });
  const geminiOk = (args: unknown) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ functionCall: { name: "fill_offer_form", args } }] } }] }) });
  it("rate limit Gemini (429) => Groq", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const f = vi.fn(async (url: string) => (url.includes("googleapis") ? { ok: false, status: 429 } : groqOk({ title: "Ingénieur Data" }))) as unknown as typeof fetch;
    const r = await callTool(FILL_OFFER_TOOL, "s", "u", { env: both, fetch: f });
    expect(r?.provider).toBe("groq");
    expect(r?.attempts.map((a) => [a.provider, a.ok])).toEqual([["gemini", false], ["groq", true]]);
  });
  it("Groq prioritaire en erreur => Gemini ; modèle Groq inaccessible (404) => modèle de secours", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const models: string[] = [];
    const f = vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("googleapis")) return geminiOk({ title: "Stagiaire Java" });
      const m = JSON.parse(init.body as string).model as string;
      models.push(m);
      return { ok: false, status: m === "llama-3.3-70b-versatile" ? 404 : 503 };
    }) as unknown as typeof fetch;
    const r = await callTool(FILL_OFFER_TOOL, "s", "u", { env: { ...both, AI_PROVIDER: "groq" }, fetch: f });
    expect(r).toMatchObject({ provider: "gemini", args: { title: "Stagiaire Java" } });
    expect(models).toEqual(["llama-3.3-70b-versatile", "openai/gpt-oss-120b"]);
  });
  it("tous en échec, ou aucun fournisseur : null (repli déterministe)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = vi.fn(async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch;
    expect(await callTool(FILL_OFFER_TOOL, "s", "u", { env: both, fetch: f })).toBeNull();
    const d = await extractOfferDraft("Stagiaire Développeur Java\nJava requis", dict, { env: {} });
    expect(d.provider).toBe("local");
    expect(d.draft.title).toBe("Stagiaire Développeur Java");
  });
});
describe("contrôle des valeurs du LLM", () => {
  const text = "Ingénieur Data & IA à Casablanca, stage de 6 mois, 2 postes. Python et SQL requis, Kafka serait un plus.";
  const base = parseOfferText(text, dict);
  it("titre invalide, chiffre inventé, outil inconnu, domaine hors liste : écartés", () => {
    const d = mergeLlmOffer(base, { title: "6 mois", durationMonths: 9, positionsCount: 2, requiredTools: ["Python", "Cobol"], optionalTools: ["Kafka"], domain: "astrologie" }, text, dict);
    expect(d.title).toBe("Ingénieur Data & IA");
    expect(d.duration_months).toBe(6); // 9 n'apparaît pas dans le texte
    expect(d.positions).toBe(2);
    expect(ids(d.required_tools)).toEqual(["python", "sql"]); // Cobol inconnu ignoré, SQL conservé
    expect(ids(d.desired_tools)).toEqual(["kafka"]);
    expect(d.domain_category_id).toBe(base.domain_category_id);
  });
  it("valeurs valides du LLM retenues (titre présent dans le texte, domaine cohérent)", () => {
    const d = mergeLlmOffer(base, { title: "Ingénieur Data & IA", domain: "ai_ml", durationMonths: 6 }, text, dict);
    expect(d).toMatchObject({ title: "Ingénieur Data & IA", domain_category_id: "ai_ml", duration_months: 6 });
  });
  it("Tool Calling de bout en bout (fetch simulé)", async () => {
    resetCooldowns();
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { tool_calls: [{ function: { name: "fill_offer_form", arguments: JSON.stringify({ title: "Ingénieur Data & IA", city: "Casablanca", durationMonths: 6, positionsCount: 2, requiredTools: ["Python", "SQL"], optionalTools: ["Kafka"], domain: "data" }) } }] } }] }) })) as unknown as typeof fetch;
    const r = await extractOfferDraft(text, dict, { env: { GROQ_API_KEY: "g" }, fetch: f });
    expect(r.provider).toBe("groq");
    expect(r.draft).toMatchObject({ title: "Ingénieur Data & IA", city: "Casablanca", duration_months: 6, positions: 2, domain_category_id: "data" });
  });
});

describe("actions de l'Assistant RH sur le formulaire", () => {
  it("modifier un champ, ajouter / retirer des outils, pondérations, étape", () => {
    expect(parseOfferCommand("Change le titre en Ingénieur Data & IA et la ville à Rabat", dict)).toEqual([
      { type: "set_field", field: "title", value: "Ingénieur Data & IA" },
      { type: "set_field", field: "city", value: "Rabat" },
    ]);
    expect(parseOfferCommand("ajoute Docker et Spark en bonus", dict)).toEqual([{ type: "add_tools", kind: "optional", tools: [{ skill_id: "custom:docker", label: "Docker" }, { skill_id: "custom:spark", label: "Spark" }] }]);
    expect(parseOfferCommand("retire Kafka", dict)).toEqual([{ type: "remove_tools", tools: [{ skill_id: "custom:kafka", label: "Kafka" }] }]);
    expect(parseOfferCommand("mets les pondérations à 50 / 30 / 20", dict)).toEqual([{ type: "set_weights", weights: { projects: 50, certifications: 30, experiences: 20 } }]);
    expect(parseOfferCommand("passe la durée à 5 mois", dict)).toEqual([{ type: "set_field", field: "duration_months", value: "5" }]);
    expect(parseOfferCommand("va à l'étape 4", dict)).toEqual([{ type: "goto_step", step: 4 }]);
  });
  it("pas une commande => aucune action ; pondérations ≠ 100 refusées", () => {
    expect(parseOfferCommand("Comment fonctionne le classement ?", dict)).toEqual([]);
    expect(parseOfferCommand("mets les pondérations à 50 / 30 / 30", dict)).toEqual([]);
  });
  it("commande non comprise par les règles => Tool Calling, valeurs revalidées", async () => {
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { tool_calls: [{ function: { name: "edit_offer_form", arguments: JSON.stringify({ add_required: ["Java", "Fortran"], positions: 500 }) } }] } }] }) })) as unknown as typeof fetch;
    const acts = await interpretOfferCommand("modifie l'offre pour exiger la maîtrise de Java", dict, { env: { GROQ_API_KEY: "g" }, fetch: f });
    expect(acts).toEqual([{ type: "add_tools", kind: "required", tools: [{ skill_id: "custom:java", label: "Java" }] }]);
  });
  it("application au brouillon et conseil (champs manquants)", () => {
    const d = parseOfferText("Orienté projets concrets\nPython requis", dict);
    expect(adviseOffer(d, "fr").missing).toEqual(expect.arrayContaining(["Intitulé du poste", "Ville", "Durée (mois)"]));
    const after = applyActionsToDraft(d, [{ type: "set_field", field: "title", value: "Stagiaire Data" }, { type: "add_tools", kind: "optional", tools: [{ skill_id: "custom:python", label: "Python" }] }])!;
    expect(after.title).toBe("Stagiaire Data");
    expect(after.warnings).not.toContain(TITLE_MISSING);
    expect(ids(after.required_tools)).toEqual([]);
    expect(ids(after.desired_tools)).toEqual(["python"]);
  });
  it("conversation : la commande renvoie les actions typées à appliquer", async () => {
    const r = await runConversation({ message: "ajoute Docker en bonus", history: [], targetRole: null, audience: "company" }, {
      simHref: () => null, offerCommand: async (m) => parseOfferCommand(m, dict), offerDraft: null,
    });
    expect(r.kind).toBe("offer_actions");
    expect(r.formActions).toEqual([{ type: "add_tools", kind: "optional", tools: [{ skill_id: "custom:docker", label: "Docker" }] }]);
  });
  it("conversation : conseil sur le brouillon en cours", async () => {
    const r = await runConversation({ message: "Qu'est-ce qui manque dans mon offre ?", history: [], targetRole: null, audience: "company" }, {
      simHref: () => null, offerDraft: parseOfferText("Orienté projets concrets\nPython requis", dict),
    });
    expect(r.kind).toBe("offer_advice");
    expect(r.answer.sections[0].bullets).toContain("Intitulé du poste");
  });
});
