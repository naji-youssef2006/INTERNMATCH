import type { SupabaseClient } from "@supabase/supabase-js";

/** Nombre de candidatures par offre (agrégat seulement, clé service : aucune donnée de candidat). */
export async function applicantCounts(admin: SupabaseClient, offerIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!offerIds.length) return out;
  const { data } = await admin.from("applications").select("offer_id").in("offer_id", offerIds).limit(20_000);
  for (const r of data ?? []) out.set(r.offer_id, (out.get(r.offer_id) ?? 0) + 1);
  return out;
}

/** Nom et logo des entreprises (tolérant avant la migration 0010). */
export async function companyMeta(admin: SupabaseClient, ids: string[]): Promise<Map<string, { name: string; logo_url: string | null }>> {
  const uniq = [...new Set(ids)].filter(Boolean);
  if (!uniq.length) return new Map();
  let res = await admin.from("companies").select("id, name, logo_url").in("id", uniq);
  if (res.error) res = (await admin.from("companies").select("id, name").in("id", uniq)) as typeof res;
  return new Map((res.data ?? []).map((c: { id: string; name: string; logo_url?: string | null }) => [c.id, { name: c.name, logo_url: c.logo_url ?? null }]));
}
