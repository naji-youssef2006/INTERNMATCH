import type { SupabaseClient } from "@supabase/supabase-js";
import { scoreCandidate } from "./scoring/engine";
import { isTestOffer } from "./offers/company-name";
import { loadCandidate, loadOfferRules, loadScoringConfig } from "./scoring/load";
import type { Candidate, OfferRules, ScoreResult, ScoringConfig } from "./scoring/types";
import type { CertSuggestion } from "./feedback";
import { isOfferOpen } from "./offers/time";
import { validateRules } from "./scoring/engine";
import type { MarketOffer } from "./market";

export type RecommendedOffer = {
  id: string; title: string; city: string | null; company: string | null; domain: string | null;
  company_id: string; logo_url: string | null; image_url: string | null; deadline_at: string | null; profile_mode: string | null;
  published_at: string | null; duration: number | null; rules: OfferRules; result: ScoreResult;
};

/** Offre publiée et visible mais non notée (règles illisibles ou invalides) : affichée sans score, jamais masquée. */
export type UnscoredOffer = Omit<RecommendedOffer, "rules" | "result"> & { error: string };
export type OfferContexts = { candidate: Candidate; cfg: ScoringConfig; offers: RecommendedOffer[]; unscored: UnscoredOffer[] };

type OfferRow = Record<string, unknown> & { id: string; title: string };
const baseOffer = (o: OfferRow): Omit<RecommendedOffer, "rules" | "result"> => ({
  id: o.id, title: o.title, city: (o.city as string | null) ?? null, duration: (o.duration_months as number | null) ?? null,
  domain: (o.domain_category_id as string | null) ?? null, company_id: o.company_id as string, logo_url: (o.logo_url as string | null) ?? null,
  image_url: (o.image_url as string | null) ?? null,
  deadline_at: (o.deadline_at as string | null) ?? null, profile_mode: (o.profile_mode as string | null) ?? "standard",
  // Repli sûr : une offre publiée sans date de publication reste datée (création), donc visible dans le radar.
  published_at: (o.published_at as string | null) ?? (o.created_at as string | null) ?? null,
  company: (o.companies as { name: string } | null)?.name ?? null,
});
/** Règles d'une offre : une seconde tentative en cas d'erreur réseau transitoire. */
async function rulesWithRetry(db: SupabaseClient, offerId: string): Promise<OfferRules> {
  try {
    return await loadOfferRules(db, offerId);
  } catch {
    return loadOfferRules(db, offerId);
  }
}

/**
 * Offres publiées notées pour un candidat (même moteur que le classement RH). Règles chargées en parallèle ;
 * une offre aux règles invalides est ignorée sans faire échouer la page. `openOnly` : exclut les offres expirées.
 */
export async function loadOfferContexts(
  db: SupabaseClient, studentId: string, opts: { domain?: string | null; openOnly?: boolean } = {},
): Promise<OfferContexts> {
  let q = db.from("pfe_offers").select("*, companies(name)").eq("status", "published")
    .order("published_at", { ascending: false, nullsFirst: false }).limit(300);
  if (opts.domain) q = q.eq("domain_category_id", opts.domain);
  const [{ data }, candidate, cfg] = await Promise.all([q, loadCandidate(db, studentId), loadScoringConfig(db)]);
  const rows = ((data ?? []) as OfferRow[])
    .filter((o) => !opts.openOnly || isOfferOpen(o as { status?: string; deadline_at?: string | null }))
    // Garde-fou : les offres de test (titre ou entreprise du type « PFE P13 1 », « P13 d5b16104 ») n'apparaissent jamais.
    .filter((o) => !isTestOffer({ title: (o as { title?: string | null }).title, company: (o as { companies?: { name?: string | null } | null }).companies?.name }));
  const offers: RecommendedOffer[] = [];
  const unscored: UnscoredOffer[] = [];
  await Promise.all(rows.map(async (o) => {
    const base = baseOffer(o);
    try {
      const rules = await rulesWithRetry(db, o.id);
      offers.push({ ...base, rules, result: scoreCandidate(rules, candidate, cfg) });
    } catch (e) {
      // Jamais de disparition silencieuse : l'offre reste listée (sans score) et l'anomalie est journalisée.
      const error = (e as Error)?.message ?? "règles indisponibles";
      console.warn("[offers] offre publiée non notée", { offerId: o.id, error });
      unscored.push({ ...base, error });
    }
  }));
  // Ordre stable (Promise.all pousse dans l'ordre de résolution).
  const order = new Map(rows.map((o, i) => [o.id, i]));
  offers.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  unscored.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  return { candidate, cfg, offers, unscored };
}
/** Offres publiées triées par compatibilité décroissante pour un candidat. */
export async function recommendOffers(db: SupabaseClient, studentId: string, domain?: string | null): Promise<RecommendedOffer[]> {
  const { offers } = await loadOfferContexts(db, studentId, { domain });
  return offers.sort((a, b) => b.result.total - a.result.total || a.title.localeCompare(b.title));
}

/** Certifications de niveau 1 ou 2 des catégories de l'offre que le candidat ne détient pas. */
export async function missingCertSuggestions(db: SupabaseClient, studentId: string, categories: string[]): Promise<CertSuggestion[]> {
  if (!categories.length) return [];
  const [{ data: catalog }, { data: held }] = await Promise.all([
    db.from("certification_catalog").select("cert_id, name, category_id, default_tier")
      .in("category_id", categories).lte("default_tier", 2).eq("status", "actif").eq("review_status", "validated").order("default_tier").limit(200),
    db.from("student_certifications").select("cert_id").eq("student_id", studentId),
  ]);
  const have = new Set((held ?? []).map((h) => h.cert_id));
  return (catalog ?? []).filter((c) => !have.has(c.cert_id)).map((c) => ({ name: c.name, category_id: c.category_id, tier: c.default_tier }));
}

/** Offres notées -> offres de marché (radar, recommandations), sans nouvelle requête. */
export const toMarketOffers = (offers: RecommendedOffer[]): MarketOffer[] =>
  offers.map((o) => ({ id: o.id, title: o.title, domain: o.domain, profile_mode: o.profile_mode, publishedAt: o.published_at, rules: o.rules }));

/**
 * Offres publiées (règles visibles par tous via la RLS) pour l'analyse de marché, sans notation de candidat :
 * utilisé côté entreprise. Règles chargées en parallèle ; les règles invalides sont ignorées.
 */
export async function loadMarketOffers(db: SupabaseClient, opts: { openOnly?: boolean; excludeOfferId?: string } = {}): Promise<MarketOffer[]> {
  const { data } = await db.from("pfe_offers").select("*").eq("status", "published").limit(300);
  const rows = (data ?? []).filter((o) => (!opts.openOnly || isOfferOpen(o)) && o.id !== opts.excludeOfferId);
  const out = await Promise.all(rows.map(async (o): Promise<MarketOffer | null> => {
    try {
      const rules = await loadOfferRules(db, o.id);
      validateRules(rules);
      return { id: o.id, title: o.title, domain: o.domain_category_id ?? null, profile_mode: o.profile_mode ?? "standard", publishedAt: o.published_at ?? o.created_at ?? null, rules };
    } catch (e) {
      console.warn("[market] offre ignorée de l'analyse de marché", { offerId: o.id, error: (e as Error)?.message });
      return null;
    }
  }));
  return out.filter((x): x is MarketOffer => x !== null);
}