/** Catalogue IT, validation des photos d'offres et assistant candidat sur les offres réelles. */
import { describe, expect, it } from "vitest";
import { OFFER_CATALOG, assertCatalogIsIt } from "@/lib/offers/catalog";
import { isOfferImageUrl, offerImagePath, sniffImageType, validateOfferImage } from "@/lib/offers/images";
import { isOfferQuestion, offerGap, offerSearchAnswer, parseOfferQuery, searchOffers } from "@/lib/agent/offer-search";
import { runConversation } from "@/lib/agent/conversation";
import type { RecommendedOffer } from "@/lib/recommendations";
import { scoreCandidate } from "@/lib/scoring/engine";
import { DEFAULT_CONFIG, type Candidate, type OfferRules } from "@/lib/scoring/types";

describe("catalogue d'offres IT", () => {
  it("100 % IT, slugs uniques, outils indispensables et souhaitables distincts", () => {
    expect(() => assertCatalogIsIt()).not.toThrow();
    expect(OFFER_CATALOG.length).toBe(57);
    expect(OFFER_CATALOG.every((o) => o.durationMonths === 6)).toBe(true);
    expect(new Set(OFFER_CATALOG.map((o) => o.domain)).size).toBeGreaterThanOrEqual(8);
  });
  it("refuse une offre hors IT", () => {
    const rh = { ...OFFER_CATALOG[0], slug: "it-rh", title: "Chargé de recrutement RH" };
    expect(() => assertCatalogIsIt([rh])).toThrow(/hors IT/);
  });
});

describe("photo d'offre", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  it("type réel vérifié sur les octets, taille limitée à 3 Mo", () => {
    expect(sniffImageType(png)).toBe("image/png");
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageType(new TextEncoder().encode("RIFF1234WEBPVP8 "))).toBe("image/webp");
    expect(validateOfferImage(10, new TextEncoder().encode("<svg>"))).toMatchObject({ ok: false });
    expect(validateOfferImage(3 * 1024 * 1024 + 1, png)).toMatchObject({ ok: false, error: expect.stringMatching(/3 Mo/) });
    expect(validateOfferImage(1000, png)).toEqual({ ok: true, type: "image/png", ext: "png" });
  });
  it("seules les URL du bucket offer-images sont acceptées", () => {
    const base = "https://x.supabase.co";
    expect(isOfferImageUrl(`${base}/storage/v1/object/public/offer-images/c1/a.png`, base)).toBe(true);
    expect(isOfferImageUrl("https://evil.example/a.png", base)).toBe(false);
    expect(offerImagePath(`${base}/storage/v1/object/public/offer-images/c1/a.png`)).toBe("c1/a.png");
  });
});

const cfg = { ...DEFAULT_CONFIG, verificationEnabled: false, now: new Date("2026-06-01T00:00:00Z") };
const rules = (req: string[], opt: string[] = []): OfferRules => ({
  labels: Object.fromEntries([...req, ...opt].map((t) => [`custom:${t}`, t])),
  weights: { projects: 100, certifications: 0, experiences: 0 },
  projects: { requiredTools: req.map((t) => ({ skill_id: `custom:${t}`, points: 3 })), desiredTools: opt.map((t) => ({ skill_id: `custom:${t}`, points: 1 })), tasks: [], reliability: [] },
  certifications: { categories: [], tierPoints: {}, certRules: [], issuerRules: [], capPoints: 10, maxPerCategory: 2, expiredFactor: 0.5 },
  experiences: { duration: { over24: 5, from12to24: 3, under12: 1 }, missions: [], positionTypes: [], sectors: [] },
});
const me: Candidate = { projects: [{ id: "p", name: "ETL", skills: [{ skill_id: "custom:Python", evidence: "proven" }, { skill_id: "custom:SQL", evidence: "proven" }], tasks: [], publicRepo: true, pushedAt: cfg.now.toISOString(), commits: 20, isTeam: false, roleText: null }], certifications: [], experiences: [] };
const offer = (id: string, title: string, city: string, domain: string, months: number, req: string[], opt: string[] = []): RecommendedOffer => {
  const r = rules(req, opt);
  return { id, title, city, domain, duration: months, company: "Sahara Data Labs", company_id: "c", logo_url: null, image_url: null, deadline_at: null, profile_mode: "standard", published_at: null, rules: r, result: scoreCandidate(r, me, cfg) };
};
const offers = [
  offer("a", "Ingénieur Data Engineer", "Casablanca", "data", 6, ["Python", "SQL", "Spark"], ["Kafka"]),
  offer("b", "Stagiaire BI", "Rabat", "data", 5, ["SQL", "Power BI"]),
  offer("c", "Analyste SOC", "Casablanca", "cybersecurity", 6, ["Splunk", "Linux"]),
];
const ref = { cities: ["Casablanca", "Rabat", "Tanger", "Autre"], skills: ["Python", "SQL", "Spark", "Kafka", "Power BI", "Splunk", "Linux"].map((l) => ({ skill_id: `custom:${l}`, label: l, aliases: [] })), companies: ["Sahara Data Labs"] };

describe("assistant candidat : offres réelles", () => {
  it("détection des questions sur les offres", () => {
    expect(isOfferQuestion("Quelles offres Data à Casablanca ?")).toBe(true);
    expect(isOfferQuestion("Bonjour")).toBe(false);
  });
  it("recherche filtrée et analyse d'écart exacte (indispensables manquants, souhaitables)", () => {
    const r = searchOffers(offers, parseOfferQuery("Quelles offres data à Casablanca me correspondent ?", ref));
    expect(r.exact).toBe(true);
    expect(r.offers.map((o) => o.id)).toEqual(["a"]);
    expect(offerGap(offers[0])).toEqual({ missingRequired: ["Spark"], missingOptional: ["Kafka"], matched: ["Python", "SQL"] });
  });
  it("comparaison Casablanca vs Rabat", () => {
    const q = parseOfferQuery("Compare les offres data à Casablanca et Rabat", ref);
    expect(q).toMatchObject({ compare: true, domain: "data", cities: ["Casablanca", "Rabat"] });
    const a = offerSearchAnswer(searchOffers(offers, q), "fr");
    expect(a.sections[0].heading).toBe("Comparaison");
    expect(a.sections[0].bullets.join(" ")).toMatch(/Casablanca : 1 offre.*Rabat : 1 offre|Rabat : 1 offre.*Casablanca : 1 offre/);
  });
  it("rien d'exact : le dit clairement et propose les offres réelles les plus proches (jamais inventées)", () => {
    const r = searchOffers(offers, parseOfferQuery("Je cherche des offres cybersécurité à Tanger", ref));
    expect(r.exact).toBe(false);
    expect(r.relaxed).toEqual(["company", "tools", "duration", "domain", "cities"].slice(0, r.relaxed.length));
    expect(r.offers.every((o) => offers.some((x) => x.id === o.id))).toBe(true);
    const a = offerSearchAnswer(r, "fr");
    expect(a.summary).toMatch(/^Aucune offre ne correspond exactement/);
  });
  it("conversation : réponse locale ancrée sur les offres réelles", async () => {
    const r = await runConversation({ message: "Quelles offres data à Casablanca me correspondent ?", history: [], targetRole: null, audience: "student" }, {
      makeTools: () => { throw new Error("non utilisé"); }, simHref: () => null,
      searchOffers: async (m) => searchOffers(offers, parseOfferQuery(m, ref)),
    });
    expect(r.kind).toBe("offer_search");
    expect(r.answer.sections[0].heading).toContain("Ingénieur Data Engineer");
    expect(r.answer.actions[0].href).toBe("/student/offers/a");
  });
});
