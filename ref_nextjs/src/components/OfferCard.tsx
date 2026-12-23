import Link from "next/link";
import { CompanyLogo } from "@/components/CompanyLogo";
import { Countdown } from "@/components/Countdown";
import { CATEGORY_LABELS } from "@/lib/certifications/labels";

const MODE_LABELS: Record<string, string> = { standard: "Standard", balanced: "Profil polyvalent", specialist: "Profil spécialiste" };

export type OfferCardData = {
  href: string; title: string; company: string | null; logoUrl?: string | null; city?: string | null;
  durationMonths?: number | null; domain?: string | null; profileMode?: string | null; applicants?: number | null;
  deadline?: string | null; demo?: boolean;
  /** Photo de l'offre (bucket offer-images) ; visuel de secours si absente. */
  imageUrl?: string | null;
};
const FALLBACK: Record<string, string> = {
  data: "from-sky-500 to-indigo-600", ai_ml: "from-violet-500 to-fuchsia-600", cloud: "from-cyan-500 to-blue-600",
  devops_platform: "from-emerald-500 to-teal-600", cybersecurity: "from-slate-700 to-slate-900", networks_telecom: "from-amber-500 to-orange-600",
  software_development: "from-indigo-500 to-blue-700", business_systems: "from-rose-500 to-pink-600", systems_infrastructure: "from-lime-600 to-green-700",
};

/** Bandeau visuel de la carte : photo de l'offre, sinon dégradé du domaine (jamais d'image cassée). */
function OfferVisual({ o }: { o: OfferCardData }) {
  if (o.imageUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={o.imageUrl} alt="" loading="lazy" className="h-28 w-full rounded-t-xl object-cover" />;
  }
  return (
    <div className={`flex h-28 w-full items-end rounded-t-xl bg-gradient-to-br p-3 ${FALLBACK[o.domain ?? ""] ?? "from-slate-500 to-slate-700"}`} aria-hidden>
      <span className="text-xs font-semibold uppercase tracking-wide text-white/90">{o.domain ? CATEGORY_LABELS[o.domain] ?? o.domain : "Stage PFE"}</span>
    </div>
  );
}

/** Carte d'offre façon LinkedIn : logo, titre, entreprise, lieu, stratégie, candidats, temps restant. */
export function OfferCard({ o, aside, footer }: { o: OfferCardData; aside?: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <article className="card card-hover flex h-full flex-col overflow-hidden p-0">
      <OfferVisual o={o} />
      <div className="flex flex-1 gap-4 p-4">
      <CompanyLogo name={o.company ?? o.title} url={o.logoUrl} />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <Link href={o.href} className="block truncate font-semibold text-slate-900 hover:text-brand-600 hover:underline">{o.title}</Link>
            <p className="truncate text-sm text-slate-600">{o.company ?? "Entreprise"}</p>
            <p className="text-xs text-slate-500">
              {[o.city ?? "Maroc", "Stage PFE", o.durationMonths ? `${o.durationMonths} mois` : null].filter(Boolean).join(" · ")}
            </p>
          </div>
          {aside}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {o.domain && <span className="badge badge-blue">{CATEGORY_LABELS[o.domain] ?? o.domain}</span>}
          {o.profileMode && o.profileMode !== "standard" && <span className="badge badge-slate">{MODE_LABELS[o.profileMode] ?? o.profileMode}</span>}
          {o.applicants != null && <span className="badge badge-slate">{o.applicants} candidat{o.applicants > 1 ? "s" : ""}</span>}
          {o.demo && <span className="badge badge-amber">Démonstration</span>}
          <Countdown deadline={o.deadline} />
        </div>
        {footer}
      </div>
      </div>
    </article>
  );
}
