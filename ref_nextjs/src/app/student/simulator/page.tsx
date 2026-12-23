import Link from "next/link";
import { z } from "zod";
import { requireStudent } from "@/lib/profile/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { cachedOfferContexts } from "@/lib/cached";
import { loadOfferWhatIfContext } from "@/lib/whatif";
import { loadWhatIfPanelData } from "@/lib/whatif-panel";
import { compatibility } from "@/lib/scoring/engine";
import { isOfferOpen } from "@/lib/offers/time";
import { EmptyState, PageHeader } from "@/components/ui";
import { InfoPopover } from "@/components/ui/InfoPopover";
import { WhatIfPanel } from "../applications/[id]/WhatIfPanel";
import { applyToOffer } from "../offers/actions";

export const dynamic = "force-dynamic";

const chip = (on: boolean) => `rounded-full border px-3 py-1.5 text-sm transition ${on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-brand-500"}`;

/**
 * Simulateur « Et si... ? » sur UNE offre, au choix : une offre où l'étudiant a postulé (rang exact) ou n'importe
 * quelle offre ouverte (mode simulation : aucune candidature n'est créée). Postuler reste une action séparée.
 */
export default async function SimulatorPage({ searchParams }: { searchParams: Promise<{ offer?: string; app?: string; sim?: string }> }) {
  const sp = await searchParams;
  const { profile, supabase } = await requireStudent("/student/simulator");
  const [ctx, { data: apps }] = await Promise.all([
    cachedOfferContexts(profile.id, true),
    supabase.from("applications").select("id, offer_id").eq("student_id", profile.id),
  ]);
  const appliedBy = new Map((apps ?? []).map((a) => [a.offer_id as string, a.id as string]));
  const offers = [...ctx.offers].sort((a, b) => Number(appliedBy.has(b.id)) - Number(appliedBy.has(a.id)) || b.result.total - a.result.total || a.title.localeCompare(b.title));

  // Compatibilité : ?app=<candidature> désigne l'offre de cette candidature.
  const wantedApp = z.uuid().safeParse(sp.app);
  const fromApp = wantedApp.success ? (apps ?? []).find((a) => a.id === wantedApp.data)?.offer_id : undefined;
  const wanted = z.uuid().safeParse(sp.offer ?? fromApp);
  const current = wanted.success ? offers.find((o) => o.id === wanted.data) ?? null : null;
  const applicationId = current ? appliedBy.get(current.id) ?? null : null;
  const keep = sp.sim ? `&sim=${encodeURIComponent(sp.sim)}` : "";

  const header = (
    <PageHeader eyebrow="Espace étudiant"
      title={<span className="flex items-center gap-3">Simulateur Et si...? <InfoPopover title="Simulation sans candidature">Choisis n&apos;importe quelle offre ouverte : ton score est recalculé avec ses règles exactes. Simuler ne crée aucune candidature.</InfoPopover></span>} />
  );
  if (!offers.length) {
    return <div className="space-y-6">{header}<EmptyState title="Aucune offre ouverte à simuler pour le moment" /></div>;
  }

  const data = current
    ? await loadOfferWhatIfContext(supabase, createAdminClient(), profile.id, current.id).then((c) => loadWhatIfPanelData(supabase, c, sp.sim)).catch(() => null)
    : null;
  const mine = offers.filter((o) => appliedBy.has(o.id));
  const others = offers.filter((o) => !appliedBy.has(o.id));

  return (
    <div className="space-y-6">
      {header}
      <section className="space-y-3" data-testid="sim-picker">
        <p className="label">1. Choisis l&apos;offre à simuler</p>
        {mine.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs text-slate-500">Mes candidatures</p>
            <nav className="flex flex-wrap gap-2" aria-label="Offres où j'ai postulé">
              {mine.map((o) => (
                <Link key={o.id} href={`/student/simulator?offer=${o.id}${keep}`} scroll={false} aria-current={o.id === current?.id ? "true" : undefined} className={chip(o.id === current?.id)}>
                  {o.title}{o.company ? <span className="opacity-70"> · {o.company}</span> : null}
                </Link>
              ))}
            </nav>
          </div>
        )}
        {others.length > 0 && (
          // Sélection par formulaire GET : choisir une offre ne fait que changer l'adresse, jamais de candidature.
          <form method="get" action="/student/simulator" className="flex flex-wrap items-center gap-2">
            {sp.sim && <input type="hidden" name="sim" value={sp.sim} />}
            <label htmlFor="sim-offer" className="text-xs text-slate-500">{mine.length ? "Ou une autre offre ouverte" : "Offres ouvertes"}</label>
            <select id="sim-offer" name="offer" defaultValue={current && !applicationId ? current.id : ""} className="input w-auto max-w-full py-1.5 text-sm">
              <option value="" disabled>Choisir une offre…</option>
              {others.map((o) => <option key={o.id} value={o.id}>{o.title}{o.company ? ` · ${o.company}` : ""} ({compatibility(o.result.total)}/100)</option>)}
            </select>
            <button className="btn btn-secondary btn-sm">Simuler cette offre</button>
          </form>
        )}
      </section>

      {current && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm">
          <span className="min-w-0">
            <span className="font-medium text-slate-900">{current.title}</span>
            <span className="text-slate-500">{current.company ? ` · ${current.company}` : ""}</span>
            <span className={`badge ml-2 ${applicationId ? "badge-blue" : "badge-slate"}`}>{applicationId ? "Candidature envoyée" : "Mode simulation : aucune candidature"}</span>
          </span>
          <span className="flex gap-2">
            <Link href={`/student/offers/${current.id}`} className="btn btn-ghost btn-sm">Voir l&apos;offre</Link>
            {!applicationId && isOfferOpen({ status: "published", deadline_at: current.deadline_at }) && (
              <form action={applyToOffer}>
                <input type="hidden" name="offer_id" value={current.id} />
                <button className="btn btn-secondary btn-sm" title="Envoie une vraie candidature à l'entreprise">Postuler pour de vrai</button>
              </form>
            )}
          </span>
        </div>
      )}

      {current && (data ? (
        <WhatIfPanel key={current.id} applicationId={applicationId} offerId={current.id} {...data.panel} />
      ) : (
        <EmptyState title="Simulation indisponible pour cette offre" description="Réessaie dans un instant." />
      ))}
    </div>
  );
}
