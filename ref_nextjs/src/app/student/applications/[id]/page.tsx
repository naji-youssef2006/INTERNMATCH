import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStudent } from "@/lib/profile/server";
import { loadWhatIfPanelData } from "@/lib/whatif-panel";
import { createAdminClient } from "@/lib/supabase/admin";
import { lostOnTotal } from "@/lib/feedback";
import { cohortSummary, loadWhatIfContext, positionFeedback } from "@/lib/whatif";
import { displayScore } from "@/lib/scoring/engine";
import { PageHeader, StatusBadge } from "@/components/ui";
import { CollapsibleSection } from "@/components/ui/CollapsibleSection";
import { WhatIfPanel } from "./WhatIfPanel";

export const dynamic = "force-dynamic";
const fmt = (n: number) => n.toFixed(1).replace(".", ",");
const TONE = { success: "alert-success", info: "alert-warning", warning: "alert-warning" } as const;

export default async function ApplicationDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ sim?: string }>;
}) {
  const { id } = await params;
  const { sim } = await searchParams;
  const { profile, supabase } = await requireStudent(`/student/applications/${id}`);
  const { data: app } = await supabase.from("applications").select("id, status, offer_id, pfe_offers(title)").eq("id", id).eq("student_id", profile.id).maybeSingle();
  if (!app) notFound();
  const title = (app.pfe_offers as unknown as { title: string } | null)?.title;

  // Calcul serveur : seules des valeurs agrégées (rang, effectif, seuils) sont affichées, jamais les autres candidats.
  const ctx = await loadWhatIfContext(supabase, createAdminClient(), profile.id, id).catch(() => null);
  const rejected = app.status === "rejected";
  const header = (
    <PageHeader eyebrow="Ma candidature" title={rejected ? "Pourquoi ma candidature n'a pas été retenue ?" : title ?? "Candidature"}
      description={<>{title} · <StatusBadge status={app.status} /></>}
      actions={<>
        <Link href="/student/recommendations" className="btn btn-secondary">Recommandations</Link>
        <Link href={`/student/offers/${app.offer_id}`} className="btn btn-secondary">Voir l&apos;offre</Link>
      </>} />
  );
  if (!ctx) return <div className="space-y-6">{header}<p className="muted">Score non disponible pour le moment : réessayez dans un instant.</p></div>;

  const r = ctx.current;
  const pos = cohortSummary(ctx);
  const { suggestions, panel } = await loadWhatIfPanelData(supabase, ctx, sim);
  const feedback = positionFeedback(ctx, suggestions);
  const unmet = r.breakdown.map((b) => ({ b, lost: lostOnTotal(b, r, ctx.rules) })).filter((x) => x.lost > 0).sort((a, b) => b.lost - a.lost).slice(0, 5);
  return (
    <div className="space-y-6">
      {header}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="card p-4"><p className="eyebrow">Score</p><p className="text-2xl font-semibold tabular-nums">{displayScore(r.total)}<span className="text-sm text-slate-400"> / 100</span></p></div>
        <div className="card p-4"><p className="eyebrow">Rang</p><p className="text-2xl font-semibold" data-testid="rank">{pos.rank}<sup className="text-sm">e</sup> <span className="text-sm font-normal text-slate-500">sur {pos.n}</span></p></div>
      </div>
      <p className={`alert ${TONE[feedback.tone]} text-sm font-medium`} data-testid="feedback">{feedback.headline}</p>

      <CollapsibleSection title="Détail de ma position" openLabel="Voir plus" closeLabel="Masquer">
        <div className="space-y-3 text-sm">
          <p>{feedback.detail}</p>
          {feedback.strengths.length > 0 && <div><p className="eyebrow">Points forts</p><ul className="list-disc pl-5">{feedback.strengths.map((s) => <li key={s}>{s}</li>)}</ul></div>}
          {feedback.levers.length > 0 && <div><p className="eyebrow">Leviers</p><ul className="list-disc pl-5">{feedback.levers.map((s) => <li key={s}>{s}</li>)}</ul></div>}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-slate-500">Percentile</dt><dd>{pos.percentile}</dd>
            <dt className="text-slate-500">Écart au top 3</dt><dd>{pos.gapTop3 > 0 ? `${fmt(pos.gapTop3)} pts` : "—"}</dd>
            {pos.gapShortlist !== null && <><dt className="text-slate-500">Seuil de présélection</dt><dd>{pos.gapShortlist > 0 ? `+${fmt(pos.gapShortlist)} pts` : "atteint"}</dd></>}
            <dt className="text-slate-500">Indice de preuve</dt><dd>{Math.round(r.trust_score ?? 0)} %</dd>
          </dl>
        </div>
      </CollapsibleSection>

      {suggestions.length > 0 && (
        <CollapsibleSection title="Pistes classées par gain" badge={suggestions.length} openLabel="Voir plus" closeLabel="Masquer">
          <ol className="space-y-2" data-testid="tips">
            {suggestions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-100 p-3 text-sm">
                <span className="min-w-0 font-medium">{s.title}</span>
                <span className="badge badge-green">+{fmt(s.gain)} pts · {s.rankAfter}<sup>e</sup></span>
              </li>
            ))}
          </ol>
        </CollapsibleSection>
      )}

      {unmet.length > 0 && (
        <CollapsibleSection title="Critères non remplis" badge={unmet.length} openLabel="Voir plus" closeLabel="Masquer">
          <ul className="space-y-1 text-xs">
            {unmet.map(({ b, lost }, i) => <li key={i}>✗ {b.reason} <span className="text-slate-500">(−{fmt(lost)} pt sur 100)</span></li>)}
          </ul>
        </CollapsibleSection>
      )}
      <WhatIfPanel applicationId={id} {...panel} />
    </div>
  );
}
