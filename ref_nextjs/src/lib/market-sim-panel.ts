import type { SupabaseClient } from "@supabase/supabase-js";
import { buildMarketRecommendations, marketDemand } from "./market";
import { toMarketOffers, type OfferContexts } from "./recommendations";
import { decodeHypothesis, type Hypothesis } from "./whatif";

type CatRow = { cert_id: string; name: string; issuer_id: string; category_id: string; default_tier: number; level: string | null; certification_issuers: { name: string } | null };
const fmtGain = (n: number) => Math.round(n * 10) / 10;

/**
 * Données du simulateur « marché » : scénarios chiffrés (certifications et projets les plus rentables),
 * compétences et tâches les plus demandées que l'étudiant n'a pas encore. Lecture seule, session RLS.
 */
export async function loadMarketSimPanelData(supabase: SupabaseClient, studentId: string, ctx: OfferContexts, sim?: string | null) {
  const market = toMarketOffers(ctx.offers);
  const categories = [...new Set(ctx.offers.flatMap((o) => o.rules.certifications.categories))];
  const [{ data: catalog }, { data: held }] = await Promise.all([
    categories.length
      ? supabase.from("certification_catalog").select("cert_id, name, issuer_id, category_id, default_tier, level, certification_issuers(name)")
        .in("category_id", categories).lte("default_tier", 2).eq("status", "actif").eq("review_status", "validated").order("default_tier").order("name").limit(400)
      : Promise.resolve({ data: [] as CatRow[] }),
    supabase.from("student_certifications").select("cert_id").eq("student_id", studentId),
  ]);
  const cat = ((catalog ?? []) as unknown as CatRow[]).map((c) => ({ ...c, issuer: c.certification_issuers?.name ?? null }));
  const reco = market.length
    ? buildMarketRecommendations({ offers: market, candidate: ctx.candidate, cfg: ctx.cfg, catalog: cat, heldCertIds: (held ?? []).map((h) => h.cert_id).filter(Boolean) as string[], maxCerts: 3, maxProjects: 2 })
    : null;
  const has = new Set(ctx.candidate.projects.flatMap((p) => p.skills.map((s) => s.skill_id)));
  const hasTask = new Set(ctx.candidate.projects.flatMap((p) => p.tasks.map((t) => t.task_id)));
  const demand = reco?.demand ?? marketDemand(market);
  const presets: { id: string; title: string; gain: number; hypothesis: Hypothesis }[] = [
    ...(reco?.projects ?? []).filter((p) => p.avgGain > 0).map((p) => ({ id: p.id, title: p.title, gain: fmtGain(p.avgGain), hypothesis: p.hypothesis })),
    ...(reco?.certifications ?? []).filter((c) => c.avgGain > 0).map((c) => ({ id: c.id, title: c.cert.name, gain: fmtGain(c.avgGain), hypothesis: c.hypothesis })),
  ];
  return {
    presets,
    skills: demand.skills.filter((s) => !has.has(s.skill_id)).slice(0, 14).map((s) => ({ id: s.skill_id, label: s.label, share: s.share })),
    tasks: demand.tasks.filter((t) => !hasTask.has(t.task_id)).slice(0, 6).map((t) => ({ id: t.task_id, label: t.label })),
    catalog: cat.map((c) => ({ cert_id: c.cert_id, name: c.name, issuer: c.issuer ?? c.issuer_id })),
    initial: decodeHypothesis(sim ?? undefined),
  };
}
