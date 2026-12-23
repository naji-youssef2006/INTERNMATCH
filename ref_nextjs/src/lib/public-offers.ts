import "server-only";

import { createClient } from "@supabase/supabase-js";
import { getPublicEnv } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { applicantCounts, companyMeta } from "@/lib/offers/stats";
import type { PublicOffer } from "@/lib/jobposting";
import { isTestOffer } from "@/lib/offers/company-name";

export type PublicOfferRow = PublicOffer & {
  id: string; domain_category_id: string | null; company_id: string; logo_url: string | null;
  deadline_at: string | null; profile_mode: string | null; applicants: number;
};

/** Offres publiées lues en anonyme (RLS) ; nom, logo et nombre de candidatures complétés côté serveur. */
export async function listPublicOffers(slug?: string): Promise<PublicOfferRow[]> {
  const env = getPublicEnv();
  const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  let q = anon.from("pfe_offers").select("*").eq("status", "published").order("published_at", { ascending: false });
  if (slug) q = q.eq("slug", slug);
  const { data } = await q.limit(200);
  const offers = (data ?? []) as Record<string, unknown>[];
  const admin = createAdminClient();
  const [meta, counts] = await Promise.all([
    companyMeta(admin, offers.map((o) => o.company_id as string)),
    applicantCounts(admin, offers.map((o) => o.id as string)),
  ]);
  // Garde-fou : jamais d'offre de test (« PFE P13 1 », « P13 d5b16104 ») sur la page publique.
  return offers.filter((o) => !isTestOffer({ title: o.title as string | null, company: meta.get(o.company_id as string)?.name ?? null })).map((o) => {
    const c = meta.get(o.company_id as string);
    return {
      ...(o as unknown as PublicOfferRow),
      company: c?.name ?? null,
      logo_url: (o.logo_url as string | null) ?? c?.logo_url ?? null,
      deadline_at: (o.deadline_at as string | null) ?? null,
      profile_mode: (o.profile_mode as string | null) ?? "standard",
      applicants: counts.get(o.id as string) ?? 0,
    };
  });
}

/** URL publique du site (sitemap, liens absolus) : APP_BASE_URL, jamais localhost en production. */
export const baseUrl = () => {
  const v = process.env.APP_BASE_URL?.trim().replace(/\/+$/, "");
  if (v && !(process.env.NODE_ENV === "production" && /localhost|127\.0\.0\.1/i.test(v))) return v;
  return process.env.NODE_ENV === "production" ? "https://pfe-match-e7588.containers.snapdeploy.app" : "http://localhost:3000";
};
