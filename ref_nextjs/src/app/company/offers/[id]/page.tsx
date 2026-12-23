import { Alert, StatusBadge } from "@/components/ui";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCompany } from "@/lib/company/server";
import { loadOfferRules } from "@/lib/scoring/load";
import { criteriaPresence } from "@/lib/scoring/engine";
import { CATEGORY_LABELS } from "@/lib/certifications/labels";
import { setOfferStatus } from "@/app/company/actions";

export const dynamic = "force-dynamic";

export default async function OfferSummaryPage({
  params, searchParams,
}: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const { error } = await searchParams;
  const { supabase, company } = await requireCompany(`/company/offers/${id}`);
  const { data: offer } = await supabase.from("pfe_offers").select("*, applications(count)").eq("id", id).eq("company_id", company!.id).maybeSingle();
  if (!offer) notFound();
  const rules = await loadOfferRules(supabase, id);
  const has = criteriaPresence(rules);
  const w = rules.weights;
  const p = rules.projects;
  const e = rules.experiences;
  const count = (offer.applications as unknown as { count: number }[])[0]?.count ?? 0;

  const statusBtn = (status: string, label: string) => (
    <form action={setOfferStatus}>
      <input type="hidden" name="offer_id" value={id} />
      <input type="hidden" name="status" value={status} />
      <button className="btn btn-primary">{label}</button>
    </form>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="page-title">{offer.title}</h1>
        <span className="flex items-center gap-2 text-sm text-slate-600" data-testid="offer-status">{count} candidature(s) <StatusBadge status={offer.status} /></span>
      </div>
      {error && <Alert>{error}</Alert>}
      <dl className="card grid gap-4 text-sm sm:grid-cols-2 [&_dt]:eyebrow [&_dd]:mt-1 [&_dd]:text-slate-800">
        <div><dt className="font-medium">Ville</dt><dd>{offer.city ?? "—"}</dd></div>
        <div><dt className="font-medium">Durée</dt><dd>{offer.duration_months ? `${offer.duration_months} mois` : "—"}</dd></div>
        <div><dt className="font-medium">Domaine</dt><dd>{offer.domain_category_id ? CATEGORY_LABELS[offer.domain_category_id] : "—"}</dd></div>
        <div><dt className="font-medium">Stratégie de profil</dt><dd>{{ standard: "Standard (pondération directe)", balanced: "Polyvalent / Équilibré", specialist: "Spécialiste / Profil de pointe" }[(offer.profile_mode as string) ?? "standard"] ?? "Standard"}</dd></div>
        <div><dt className="font-medium">Pondérations</dt><dd>Projets {w.projects} % · Certifications {w.certifications} % · Expériences {w.experiences} %</dd></div>
        <div><dt className="font-medium">Projets</dt><dd>{has.projects ? `${p.requiredTools.length} indispensable(s), ${p.desiredTools.length} souhaitable(s), ${p.tasks.length} tâche(s), ${p.reliability.length} signal(aux)` : "aucun critère"}</dd></div>
        <div><dt className="font-medium">Certifications</dt><dd>{has.certifications ? rules.certifications.categories.map((c) => CATEGORY_LABELS[c]).join(", ") : "aucune catégorie"}</dd></div>
        <div><dt className="font-medium">Expériences</dt><dd>{has.experiences ? `${e.duration ? "durée, " : ""}${e.missions.length} mission(s), ${e.positionTypes.length} type(s), ${e.sectors.length} secteur(s)` : "aucun critère"}</dd></div>
      </dl>
      <div className="flex flex-wrap gap-3">
        <Link href={`/company/offers/${id}/candidates`} className="btn btn-primary">Candidats classés ({count})</Link>
        <Link href={`/company/offers/${id}/insights`} className="btn btn-secondary">Suggestions</Link>
        <Link href={`/company/offers/${id}/edit/1`} className="btn btn-secondary">Modifier les critères</Link>
        {offer.status !== "published" && statusBtn("published", "Publier")}
        {offer.status === "published" && statusBtn("closed", "Clôturer")}
      </div>
    </div>
  );
}
