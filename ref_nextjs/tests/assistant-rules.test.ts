/** Règles de l'assistant : vraies entreprises uniquement, aucune remarque non sollicitée, prompts sobres. */
import { describe, expect, it } from "vitest";
import { isRealCompany } from "@/lib/offers/company-name";
import { marketStats, offerSearchAnswer, parseOfferQuery, searchOffers } from "@/lib/agent/offer-search";
import { INTERVIEW_PROMPT, MENTOR_PROMPT, STYLE_RULES } from "@/config/ai";
import { systemPrompt } from "@/lib/agent/groq-client";
import type { RecommendedOffer } from "@/lib/recommendations";
import { scoreCandidate } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules } from "@/lib/scoring/types";

const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-06-01T00:00:00Z") };
const empty: Candidate = { projects: [], certifications: [], experiences: [] };
const r = (): OfferRules => ({
  labels: { "custom:Docker": "Docker" }, weights: { projects: 100, certifications: 0, experiences: 0 },
  projects: { requiredTools: [{ skill_id: "custom:Docker", points: 3 }], desiredTools: [], tasks: [], reliability: [] },
  certifications: { categories: [], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
  experiences: { duration: { over24: 5, from12to24: 3, under12: 1 }, missions: [], positionTypes: [], sectors: [] },
});
const offer = (id: string, company: string | null): RecommendedOffer => ({
  id, title: `Stage DevOps ${id}`, company, city: "Casablanca", domain: "devops_platform", duration: 6, company_id: "c",
  logo_url: null, image_url: null, deadline_at: null, profile_mode: "standard", published_at: null, rules: r(), result: scoreCandidate(r(), empty, cfg),
});
const offers = [offer("a", "Intelcia"), offer("b", "PFE"), offer("c", "P13 ab12cd"), offer("d", null), offer("e", "Stage PFE"), offer("f", "Orange Maroc")];
const ref = { cities: ["Casablanca", "Autre"], skills: [{ skill_id: "custom:Docker", label: "Docker", aliases: [] }] };

describe("vraies entreprises uniquement", () => {
  it("libellés génériques, codes de test et champs vides exclus", () => {
    for (const n of ["PFE", "Stage PFE", "Projet PFE", "P13", "P14 ab12", "Entreprise", "Inconnu", "", null, "123", "test_x"]) expect(isRealCompany(n), String(n)).toBe(false);
    for (const n of ["Intelcia", "AXA GBS Maroc", "Payment Center For Africa - PCA", "inwi", "OCP Group"]) expect(isRealCompany(n), n).toBe(true);
  });
  it("recherche et statistiques : seules les offres d'entreprises réelles sont comptées", () => {
    const res = searchOffers(offers, parseOfferQuery("Quelles offres DevOps à Casablanca ?", { ...ref, companies: [] }));
    expect(res.total).toBe(2);
    expect(res.offers.map((o) => o.company).sort()).toEqual(["Intelcia", "Orange Maroc"]);
    const s = marketStats(offers, "Quelles compétences reviennent le plus en DevOps ?", ref);
    expect(s.total).toBe(2);
    expect(s.companies.map(([c]) => c).sort()).toEqual(["Intelcia", "Orange Maroc"]);
    expect(s.tools[0]).toMatchObject({ label: "Docker", required: 2 });
  });
});

describe("aucune information non demandée", () => {
  it("simple recherche : pas d'écarts ni de plan d'action, pas de remarque sur le profil", () => {
    const a = offerSearchAnswer(searchOffers(offers, parseOfferQuery("Quelles offres DevOps à Casablanca ?", { ...ref, companies: [] })), "fr");
    const txt = a.sections.flatMap((s) => [s.heading, ...s.bullets]).join("\n");
    expect(txt).not.toMatch(/Plan d'action|manquants|dans ton profil|preuve/);
  });
  it("question d'écart : écarts et plan fournis", () => {
    const a = offerSearchAnswer(searchOffers(offers, parseOfferQuery("Qu'est-ce qui me manque pour les offres DevOps ?", { ...ref, companies: [] })), "fr");
    expect(a.sections.at(-1)?.heading).toBe("Plan d'action");
    expect(a.sections[0].bullets.join(" ")).toMatch(/Indispensables manquants : Docker/);
  });
  it("prompts : réponse limitée à la demande, flux d'idée court", () => {
    for (const p of [MENTOR_PROMPT, INTERVIEW_PROMPT]) expect(p).toContain(STYLE_RULES);
    expect(MENTOR_PROMPT).toMatch(/Problème & objectif.*Étapes.*Technologies/s);
    expect(MENTOR_PROMPT).toMatch(/N'ajoute ni alternative/);
    expect(systemPrompt("fr")).toMatch(/answer ONLY what is asked; no unsolicited remark/);
    expect(systemPrompt("fr", false)).toMatch(/no unsolicited remark/);
  });
});
