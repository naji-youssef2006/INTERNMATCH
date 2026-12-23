import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStudent } from "@/lib/profile/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { scoreStudentForOffer } from "@/lib/scoring/load";
import { compatibility, displayScore } from "@/lib/scoring/engine";
import type { BreakdownItem } from "@/lib/scoring/types";
import { applyToOffer } from "../actions";
import { Countdown } from "@/components/Countdown";
import { isOfferOpen } from "@/lib/offers/time";

export const dynamic = "force-dynamic";

const CAT = { projects: "Projets", certifications: "Certifications", experiences: "Expériences" } as const;

export default async function StudentOfferPage({
  params, searchParams,
}: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; applied?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { profile, supabase } = await requireStudent(`/student/offers/${id}`);
  const { data: offer } = await supabase
    .from("pfe_offers").select("*, companies(name)")
    .eq("id", id).eq("status", "published").maybeSingle();
  if (!offer) notFound();
  const { data: application } = await supabase
    .from("applications").select("id, status, created_at").eq("offer_id", id).eq("student_id", profile.id).maybeSingle();

  // Score du candidat lui-même uniquement (jamais celui des autres). Calcul serveur, règles lues avec la clé service.
  let score: Awaited<ReturnType<typeof scoreStudentForOffer>>["result"] | null = null;
  try {
    score = (await scoreStudentForOffer(createAdminClient(), id, profile.id)).result;
  } catch {
    score = null;
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="page-title">{offer.title}</h1>
        <p className="text-sm text-slate-600">
          {(offer.companies as unknown as { name: string } | null)?.name} · {offer.city ?? "—"}
          {offer.duration_months ? ` · ${offer.duration_months} mois` : ""}
        </p>
        <div className="mt-2"><Countdown deadline={offer.deadline_at} /></div>
      </div>
      {offer.description && <p className="whitespace-pre-line text-sm">{offer.description}</p>}
      {sp.error && <p role="alert" className="alert alert-error">{sp.error}</p>}
      {sp.applied && <p role="status" className="alert alert-success">Candidature envoyée.</p>}

      {score && (
        <section className="card space-y-4">
          <h2 className="section-title">
            Compatibilité : <span data-testid="compatibility">{compatibility(score.total)} %</span>
            <span className="ml-2 text-sm font-normal text-slate-600">(score {displayScore(score.total)} / 100)</span>
          </h2>
          {(Object.keys(CAT) as (keyof typeof CAT)[]).map((k) => {
            const items = score!.breakdown.filter((b: BreakdownItem) => b.category === k);
            if (!items.length) return null;
            return (
              <div key={k}>
                <h3 className="text-sm font-medium">
                  {CAT[k]} : {Math.round(score!.points[k].obtained * 100) / 100} / {score!.points[k].max} pts
                </h3>
                <ul className="text-xs">
                  {items.map((b, i) => (
                    <li key={i} className={b.points_obtained > 0 ? "text-green-800" : "text-slate-500"}>
                      {b.points_obtained > 0 ? "✓" : "✗"} {b.reason}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </section>
      )}

      {(application || isOfferOpen(offer)) && (
        <Link href={`/student/simulator?offer=${id}`} className="btn btn-secondary btn-sm">Simuler « Et si... ? » (sans postuler)</Link>
      )}
      {application ? (
        <p className="text-sm">Candidature envoyée le {new Date(application.created_at).toLocaleDateString("fr-MA")} · statut : {application.status}</p>
      ) : !isOfferOpen(offer) ? (
        <p className="alert alert-warning" data-testid="closed">Les candidatures sont closes pour cette offre.</p>
      ) : (
        <form action={applyToOffer}>
          <input type="hidden" name="offer_id" value={id} />
          <button className="btn btn-primary px-5">Postuler à cette offre</button>
        </form>
      )}
    </div>
  );
}
