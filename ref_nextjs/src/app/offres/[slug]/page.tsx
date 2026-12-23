import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSessionProfile } from "@/lib/auth";
import type { Metadata } from "next";
import { baseUrl, listPublicOffers } from "@/lib/public-offers";
import { isDemoOffer, jobPostingJsonLd, offerPlainText, safeJsonForScript } from "@/lib/jobposting";
import { CATEGORY_LABELS } from "@/lib/certifications/labels";
import { CopyButton } from "@/components/CopyButton";

export const dynamic = "force-dynamic";

async function load(slug: string) {
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return null;
  return (await listPublicOffers(slug))[0] ?? null;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const o = await load((await params).slug);
  return o ? { title: o.title, description: (o.description ?? o.title).slice(0, 160) } : {};
}

export default async function PublicOfferPage({ params }: { params: Promise<{ slug: string }> }) {
  const o = await load((await params).slug);
  if (!o) notFound();
  // Candidat connecté : même fiche que dans son espace (score, postuler, simuler).
  const profile = await getSessionProfile().catch(() => null);
  if (profile?.hasConsented && profile.role === "student") redirect(`/student/offers/${o.id}`);
  const url = baseUrl();
  return (
    <article className="mx-auto max-w-3xl space-y-6">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonForScript(jobPostingJsonLd(o, url)) }} />
      <div className="space-y-3">
        <Link href="/offres" className="link text-sm">← Toutes les offres</Link>
        <div className="flex flex-wrap items-center gap-2">
          <span className="badge badge-slate">Stage PFE</span>
          {o.domain_category_id && <span className="badge badge-blue">{CATEGORY_LABELS[o.domain_category_id]}</span>}
          {isDemoOffer(o.slug) && <span className="badge badge-amber">Démonstration</span>}
        </div>
        <h1 className="page-title">{o.title}</h1>
        <p className="text-slate-600">
          {o.company ?? "Entreprise"} · {o.city ?? "Maroc"}
          {o.duration_months ? ` · ${o.duration_months} mois` : ""}
          {o.start_date ? ` · début ${new Date(o.start_date).toLocaleDateString("fr-MA")}` : ""}
        </p>
      </div>
      {o.description && <div className="card whitespace-pre-line text-sm leading-relaxed text-slate-700">{o.description}</div>}
      <div className="flex flex-wrap gap-2">
        <Link href={`/login?as=student&next=${encodeURIComponent(`/student/offers/${o.id}`)}`} className="btn btn-primary">Voir ma compatibilité et postuler</Link>
        <CopyButton text={offerPlainText(o, url)} />
      </div>
    </article>
  );
}
