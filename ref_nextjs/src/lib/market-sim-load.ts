import type { SupabaseClient } from "@supabase/supabase-js";
import { loadOfferContexts, type OfferContexts } from "./recommendations";
import { simulateMarket, type MarketSimResult } from "./market-sim";
import { hypothesisSchema, type CatalogCert, type Hypothesis } from "./whatif";

type CertRow = { cert_id: string; name: string; issuer_id: string; category_id: string; default_tier: number; certification_issuers: { name: string } | null };

/** Certifications validées du catalogue (lecture publique sous RLS). */
export async function catalogByIds(db: SupabaseClient, ids: string[]): Promise<CatalogCert[]> {
  if (!ids.length) return [];
  const { data } = await db.from("certification_catalog")
    .select("cert_id, name, issuer_id, category_id, default_tier, certification_issuers(name)")
    .in("cert_id", ids).eq("review_status", "validated");
  return ((data ?? []) as unknown as CertRow[]).map((r) => ({ ...r, issuer: r.certification_issuers?.name ?? null }));
}

/**
 * Simulation sur toutes les offres publiées et ouvertes (même chargement que la page Offres), sous la session
 * de l'étudiant : uniquement SELECT, jamais d'écriture. `ctx` évite un second chargement s'il est déjà connu.
 */
export async function simulateMarketFor(db: SupabaseClient, studentId: string, hypothesis: unknown, ctx?: OfferContexts): Promise<MarketSimResult> {
  const h: Hypothesis = hypothesisSchema.parse(hypothesis);
  const [contexts, catalog] = await Promise.all([
    ctx ? Promise.resolve(ctx) : loadOfferContexts(db, studentId, { openOnly: true }),
    catalogByIds(db, h.certIds),
  ]);
  return simulateMarket(contexts.offers.map((o) => ({ id: o.id, title: o.title, company: o.company, rules: o.rules })), contexts.candidate, contexts.cfg, h, catalog);
}
