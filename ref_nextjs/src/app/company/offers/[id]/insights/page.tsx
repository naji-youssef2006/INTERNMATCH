import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCompany } from "@/lib/company/server";
import { loadRankedCandidates } from "@/lib/company/candidates";
import { loadOfferRules } from "@/lib/scoring/load";
import { companyInsights, INSIGHTS } from "@/lib/feedback";
import { cachedMarketOffers } from "@/lib/cached";
import { explainTrend, marketTrends, offerVsTrends, type MarketOffer } from "@/lib/market";

export const dynamic = "force-dynamic";

export default async function InsightsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase, company } = await requireCompany(`/company/offers/${id}/insights`);
  const { data: offer } = await supabase.from("pfe_offers").select("id, title").eq("id", id).eq("company_id", company!.id).maybeSingle();
  if (!offer) notFound();
  const [rows, rules, market, { data: meta }] = await Promise.all([
    loadRankedCandidates(supabase, id), loadOfferRules(supabase, id),
    cachedMarketOffers(true, id).catch(() => []),
    supabase.from("pfe_offers").select("*").eq("id", id).maybeSingle(),
  ]);
  // Positionnement face au marché : agrégats sur les autres offres ouvertes (jamais la pondération d'une seule entreprise).
  const radar = marketTrends(market);
  const own: MarketOffer = { id, title: offer.title, domain: meta?.domain_category_id ?? null, profile_mode: meta?.profile_mode ?? "standard", publishedAt: meta?.published_at ?? null, rules };
  const vs = offerVsTrends(own, radar);
  const { insights, histogram, sample } = companyInsights(
    rows.filter((r) => r.score).map((r) => ({
      breakdown: r.breakdown, s: { projects: r.score!.s_projects, certifications: r.score!.s_certifications, experiences: r.score!.s_experiences },
    })),
    rules,
  );
  const peak = Math.max(1, ...histogram);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="page-title">Suggestions · {offer.title}</h1>
        <Link href={`/company/offers/${id}/candidates`} className="btn btn-secondary btn-sm">Candidats</Link>
      </div>
      <section className="card">
        <h2 className="section-title mb-3">Distribution des scores ({sample} candidature(s))</h2>
        <div className="flex h-40 items-end gap-1" role="img" aria-label="Histogramme des scores">
          {histogram.map((v, i) => (
            <div key={i} className="flex flex-1 flex-col items-center gap-1">
              <span className="text-xs">{v || ""}</span>
              <div className="w-full rounded-t bg-blue-600" style={{ height: `${(v / peak) * 120}px` }} />
              <span className="text-[10px] text-slate-500">{i * 10}</span>
            </div>
          ))}
        </div>
      </section>
      <section className="card space-y-3 text-sm" data-testid="market-position">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title">Votre offre face aux tendances du marché</h2>
          {vs.alignment !== null && <span className={`badge ${vs.alignment >= 60 ? "badge-green" : vs.alignment >= 30 ? "badge-amber" : "badge-slate"}`}>Alignement {vs.alignment} %</span>}
        </div>
        {!radar.totalOffers ? <p className="muted">Pas assez d&apos;autres offres ouvertes pour comparer.</p> : (
          <>
            <p className="muted">Comparaison avec {radar.totalOffers} autre(s) offre(s) ouverte(s){radar.history ? " (offres récentes vs plus anciennes)" : " (historique insuffisant : priorités actuelles)"}.</p>
            {vs.aligned.length > 0 && <div><p className="eyebrow mb-1">Déjà dans vos critères</p><ul className="list-disc pl-5">{vs.aligned.map((t) => <li key={`${t.kind}:${t.key}`}>{t.label} · {t.status} · {explainTrend(t, radar)}</li>)}</ul></div>}
            {vs.missingRising.length > 0 && <div><p className="eyebrow mb-1">Tendances montantes absentes de votre offre</p><ul className="list-disc pl-5">{vs.missingRising.slice(0, 5).map((t) => <li key={`${t.kind}:${t.key}`}>{t.label} · {t.status} · {explainTrend(t, radar)}</li>)}</ul></div>}
            {vs.declining.length > 0 && <div><p className="eyebrow mb-1">Critères en baisse sur le marché</p><ul className="list-disc pl-5">{vs.declining.map((t) => <li key={`${t.kind}:${t.key}`}>{t.label} · {explainTrend(t, radar)}</li>)}</ul></div>}
            <p className="text-xs text-slate-500">Indication seulement : vos critères restent les vôtres, rien n&apos;est modifié automatiquement.</p>
          </>
        )}
      </section>
      <section className="card text-sm">
        <h2 className="section-title mb-3">Suggestions de mise à jour des critères</h2>
        {sample < INSIGHTS.minSample ? (
          <p className="text-slate-600">Suggestions disponibles à partir de {INSIGHTS.minSample} candidatures.</p>
        ) : insights.length ? (
          <ul className="list-disc pl-5" data-testid="insights">{insights.map((x, i) => <li key={i}>{x.text}</li>)}</ul>
        ) : <p className="text-slate-600">Aucune suggestion : vos critères discriminent bien les candidatures.</p>}
        <p className="mt-2 text-xs text-slate-500">Suggestions seulement : rien n&apos;est modifié sans votre action.</p>
      </section>
    </div>
  );
}
