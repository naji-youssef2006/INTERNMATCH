import Link from "next/link";
import { requireCompany } from "@/lib/company/server";
import { EmptyState, PageHeader, StatusBadge } from "@/components/ui";
import { OfferCard } from "@/components/OfferCard";
import { CompanyLogo } from "@/components/CompanyLogo";
import { updateCompanyProfile } from "@/app/company/actions";

export const dynamic = "force-dynamic";

export default async function CompanyOffersPage({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string }> }) {
  const sp = await searchParams;
  const { supabase, company } = await requireCompany("/company/offers");
  const { data: offers } = await supabase
    .from("pfe_offers").select("*, applications(count)").eq("company_id", company!.id).order("created_at", { ascending: false });

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Espace entreprise" title={`Offres de ${company!.name}`}
        description="Créez vos offres, définissez vos critères et suivez le classement des candidatures."
        actions={<Link href="/company/offers/new" className="btn btn-primary">+ Nouvelle offre</Link>} />
      {!company!.verified_by_admin && <p className="alert alert-warning">Entreprise non vérifiée par l&apos;admin.</p>}
      {sp.error && <p role="alert" className="alert alert-error">{sp.error}</p>}
      {sp.saved && <p role="status" className="alert alert-success">Fiche entreprise enregistrée.</p>}

      <details className="card">
        <summary className="flex cursor-pointer items-center gap-3">
          <CompanyLogo name={company!.name} url={company!.logo_url} size={40} />
          <span className="section-title">Fiche entreprise et logo</span>
        </summary>
        <form action={updateCompanyProfile} className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm"><span className="label">Nom</span><input name="name" required defaultValue={company!.name} className="input" /></label>
          <label className="space-y-1 text-sm"><span className="label">Ville</span><input name="city" defaultValue={company!.city ?? ""} className="input" /></label>
          <label className="space-y-1 text-sm"><span className="label">Logo (URL https)</span><input name="logo_url" type="url" defaultValue={company!.logo_url ?? ""} placeholder="https://.../logo.png" className="input" /></label>
          <label className="space-y-1 text-sm"><span className="label">Ou téléverser (PNG, JPEG, WebP, 1 Mo max)</span><input name="logo_file" type="file" accept="image/png,image/jpeg,image/webp" className="block text-sm" /></label>
          <p className="text-xs text-slate-500 sm:col-span-2">Sans logo, un monogramme coloré est affiché.</p>
          <div className="sm:col-span-2"><button className="btn btn-primary btn-sm">Enregistrer</button></div>
        </form>
      </details>

      <ul className="grid gap-3 lg:grid-cols-2">
        {(offers ?? []).map((o) => (
          <li key={o.id}>
            <OfferCard
              o={{
                href: `/company/offers/${o.id}`, title: o.title, company: company!.name, logoUrl: o.logo_url ?? company!.logo_url,
                city: o.city, durationMonths: o.duration_months, domain: o.domain_category_id, profileMode: o.profile_mode,
                applicants: (o.applications as unknown as { count: number }[])[0]?.count ?? 0, deadline: o.status === "published" ? o.deadline_at : null, imageUrl: o.image_url ?? null,
              }}
              aside={<StatusBadge status={o.status} />}
              footer={<Link href={`/company/offers/${o.id}/candidates`} className="link text-xs">Voir le classement →</Link>}
            />
          </li>
        ))}
        {!offers?.length && (
          <li className="lg:col-span-2">
            <EmptyState title="Aucune offre pour l'instant" description="Créez votre première offre de PFE en 5 étapes."
              action={<Link href="/company/offers/new" className="btn btn-primary btn-sm">Créer une offre</Link>} />
          </li>
        )}
      </ul>
    </div>
  );
}
