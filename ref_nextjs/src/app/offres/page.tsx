import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionProfile } from "@/lib/auth";
import type { Metadata } from "next";
import { listPublicOffers } from "@/lib/public-offers";
import { isDemoOffer } from "@/lib/jobposting";
import { EmptyState, PageHeader } from "@/components/ui";
import { OfferCard } from "@/components/OfferCard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Offres de PFE", description: "Offres de projets de fin d'études publiées sur PFE-MATCH." };

export default async function PublicOffersPage() {
  // Une seule vue des offres : un compte connecté retrouve sa liste (candidat ou entreprise), sans doublon.
  const profile = await getSessionProfile().catch(() => null);
  if (profile?.hasConsented) redirect(profile.role === "company" ? "/company/offers" : "/student/offers");
  const offers = await listPublicOffers();
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Offres publiques" title="Offres de PFE"
        actions={<Link href="/login" className="btn btn-primary">Voir ma compatibilité</Link>} />
      {offers.length ? (
        <ul className="grid gap-3 md:grid-cols-2">
          {offers.map((o) => (
            <li key={o.id}>
              <OfferCard o={{
                href: `/offres/${o.slug}`, title: o.title, company: o.company, logoUrl: o.logo_url, city: o.city, durationMonths: o.duration_months,
                domain: o.domain_category_id, profileMode: o.profile_mode, applicants: o.applicants, deadline: o.deadline_at, demo: isDemoOffer(o.slug), imageUrl: (o as { image_url?: string | null }).image_url ?? null,
              }} />
            </li>
          ))}
        </ul>
      ) : <EmptyState title="Aucune offre publiée pour l'instant" />}
    </div>
  );
}