import Link from "next/link";
import { requireStudent } from "@/lib/profile/server";
import { toMarketOffers, type RecommendedOffer, type UnscoredOffer } from "@/lib/recommendations";
import { cachedOfferContexts } from "@/lib/cached";
import { marketTrends } from "@/lib/market";
import { isOfferOpen, timeLeft } from "@/lib/offers/time";
import { TrendsStrip } from "@/components/TrendsStrip";
import { keySkills } from "@/lib/feedback";
import { compatibility, displayScore } from "@/lib/scoring/engine";
import { CATEGORY_LABELS } from "@/lib/certifications/labels";
import { createAdminClient } from "@/lib/supabase/admin";
import { applicantCounts, companyMeta } from "@/lib/offers/stats";
import { cohortSummary, loadWhatIfContext } from "@/lib/whatif";
import { filterOffersForRole } from "@/lib/roles";
import { ROLE_IDS, ROLE_LABELS, isRoleId, type RoleId } from "@/lib/roles-catalog";
import { EmptyState, PageHeader, StatusBadge } from "@/components/ui";
import { OfferCard } from "@/components/OfferCard";
import { ActionDrawer } from "@/components/ui/ActionDrawer";
import { InfoPopover } from "@/components/ui/InfoPopover";
import { CollapsibleSection } from "@/components/ui/CollapsibleSection";
import { applyToOffer } from "./actions";

export const dynamic = "force-dynamic";

const TABS = [
  { id: "all", label: "Toutes les offres" },
  { id: "role", label: "Pour mon poste" },
  { id: "applied", label: "Déjà postulées" },
] as const;
type Tab = (typeof TABS)[number]["id"];
type Card = (RecommendedOffer | UnscoredOffer) & { scored: boolean };

/**
 * Espace unique des offres côté étudiant : toutes les offres publiées (aucune n'est masquée, même sans score),
 * filtre par poste visé, candidatures envoyées. Données lues sous la session de l'étudiant (RLS).
 */
export default async function StudentOffersPage({ searchParams }: { searchParams: Promise<{ tab?: string; role?: string; domain?: string }> }) {
  const sp = await searchParams;
  const tab: Tab = TABS.some((t) => t.id === sp.tab) ? (sp.tab as Tab) : "all";
  const role: RoleId | null = isRoleId(sp.role) ? sp.role : null;
  const domain = sp.domain && sp.domain in CATEGORY_LABELS ? sp.domain : null;
  const { profile, supabase } = await requireStudent("/student/offers");
  const admin = createAdminClient();
  const [ctx, { data: mine }] = await Promise.all([
    cachedOfferContexts(profile.id, false),
    supabase.from("applications").select("id, offer_id, status, created_at").eq("student_id", profile.id).order("created_at", { ascending: false }),
  ]);
  const applied = new Map((mine ?? []).map((a) => [a.offer_id as string, a]));
  const all: Card[] = [
    ...[...ctx.offers].sort((a, b) => b.result.total - a.result.total || a.title.localeCompare(b.title)).map((o) => ({ ...o, scored: true })),
    ...ctx.unscored.map((o) => ({ ...o, scored: false })),
  ];
  const roleScope = role ? filterOffersForRole(ctx.offers, role) : null;
  const roleIds = new Set(roleScope?.offers.map((o) => o.id) ?? []);
  const list = all
    .filter((o) => !domain || o.domain === domain)
    .filter((o) => tab !== "role" || (role ? roleIds.has(o.id) : false))
    .filter((o) => tab !== "applied" || applied.has(o.id));
  const radar = marketTrends(toMarketOffers(ctx.offers.filter((o) => isOfferOpen({ status: "published", deadline_at: o.deadline_at }))));
  const [meta, counts, positions] = await Promise.all([
    companyMeta(admin, list.map((o) => o.company_id)),
    applicantCounts(admin, list.map((o) => o.id)),
    // Rang (agrégats anonymes) seulement pour l'onglet des candidatures envoyées.
    tab === "applied"
      ? Promise.all(list.map((o) => loadWhatIfContext(supabase, admin, profile.id, applied.get(o.id)!.id).then(cohortSummary).catch(() => null)))
      : Promise.resolve([] as (ReturnType<typeof cohortSummary> | null)[]),
  ]);
  const href = (p: Record<string, string | null>) => {
    const q = new URLSearchParams(Object.entries({ tab, role, domain, ...p }).filter(([, v]) => v && v !== "all") as [string, string][]);
    return `/student/offers${q.size ? `?${q}` : ""}`;
  };

  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Espace étudiant"
        title={<span className="flex items-center gap-3">Offres & Marché <InfoPopover title="Score /100">Toutes les offres publiées, triées par ton score sur 100 (même moteur que le classement des recruteurs).</InfoPopover></span>} />
      <CollapsibleSection title="Tendances du marché" openLabel="Voir plus" className="card p-3">
        <TrendsStrip radar={radar} candidate={ctx.candidate} />
      </CollapsibleSection>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav className="flex gap-1 rounded-xl bg-slate-100/80 p-1" aria-label="Filtrer les offres" data-testid="offer-tabs">
          {TABS.map((t) => (
            <Link key={t.id} href={href({ tab: t.id })} scroll={false} aria-current={tab === t.id ? "page" : undefined} className={`tab ${tab === t.id ? "tab-active" : ""}`}>
              {t.label}
              <span className="badge badge-slate">{t.id === "all" ? all.length : t.id === "applied" ? applied.size : role ? roleIds.size : "?"}</span>
            </Link>
          ))}
        </nav>
        <form className="flex gap-2 text-sm">
          {tab !== "all" && <input type="hidden" name="tab" value={tab} />}
          {role && <input type="hidden" name="role" value={role} />}
          <select name="domain" defaultValue={domain ?? ""} className="input w-auto py-1.5" aria-label="Domaine">
            <option value="">Tous les domaines</option>
            {Object.entries(CATEGORY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <button className="btn btn-secondary btn-sm">Filtrer</button>
        </form>
      </div>

      {tab === "role" && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Poste visé">
          {ROLE_IDS.map((id) => (
            <Link key={id} href={href({ role: id })} scroll={false} aria-current={role === id ? "true" : undefined}
              className={`rounded-full border px-3 py-1.5 text-sm transition ${role === id ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-brand-500"}`}>
              {ROLE_LABELS[id].fr}
            </Link>
          ))}
          {roleScope && roleScope.mode !== "exact" && (
            <span className="text-xs text-slate-500">{roleScope.mode === "closest" ? "Offres les plus proches de ce poste" : "Aucune offre ciblée : tout le marché"}</span>
          )}
        </div>
      )}

      <ul className="grid gap-3 lg:grid-cols-2" data-testid="recommendations">
        {list.map((o, i) => {
          const app = applied.get(o.id);
          const open = isOfferOpen({ status: "published", deadline_at: o.deadline_at });
          const pct = o.scored ? compatibility((o as RecommendedOffer).result.total) : null;
          const pos = tab === "applied" ? positions[i] : null;
          const skills = o.scored ? keySkills((o as RecommendedOffer).result, (o as RecommendedOffer).rules) : [];
          return (
            <li key={o.id} data-testid="offer-card">
              <OfferCard
                o={{
                  href: `/student/offers/${o.id}`, title: o.title, company: o.company, logoUrl: o.logo_url ?? meta.get(o.company_id)?.logo_url,
                  city: o.city, durationMonths: o.duration, domain: o.domain, profileMode: o.profile_mode,
                  applicants: counts.get(o.id) ?? 0, deadline: o.deadline_at, imageUrl: o.image_url,
                }}
                aside={pct !== null
                  ? <span className={`badge shrink-0 text-sm tabular-nums ${pct >= 70 ? "badge-green" : pct >= 40 ? "badge-amber" : "badge-slate"}`} data-testid="compat" title="Score sur 100">{pct}/100</span>
                  : <span className="badge badge-slate shrink-0" data-testid="compat" title={(o as UnscoredOffer).error}>Score indisponible</span>}
                footer={
                  <div className="space-y-2">
                    {skills.length > 0 && (
                      <ul className="flex flex-wrap gap-1 text-xs">
                        {skills.slice(0, 3).map((k) => (
                          <li key={k.key} className={`badge ${k.ok ? "badge-green" : "badge-slate"}`} title={k.required ? "requis" : "souhaitable"}>{k.ok ? "✓" : "✗"} {k.label}</li>
                        ))}
                      </ul>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      {app ? (
                        <>
                          <StatusBadge status={app.status as string} />
                          {pos && <span className="badge badge-slate">{pos.rank}<sup>e</sup>&nbsp;sur {pos.n}</span>}
                          <Link href={`/student/simulator?app=${app.id}`} className="btn btn-primary btn-sm">Simuler</Link>
                          <Link href={`/student/applications/${app.id}`} className="btn btn-ghost btn-sm">{app.status === "rejected" ? "Pourquoi ?" : "Ma candidature"}</Link>
                        </>
                      ) : (
                        <>
                          {open ? (
                            <form action={applyToOffer}>
                              <input type="hidden" name="offer_id" value={o.id} />
                              <button className="btn btn-primary btn-sm">Postuler</button>
                            </form>
                          ) : <span className="badge badge-slate">Clôturée</span>}
                          {/* Simuler sans postuler : aucune candidature créée. */}
                          {o.scored && open && <Link href={`/student/simulator?offer=${o.id}`} className="btn btn-secondary btn-sm">Simuler</Link>}
                        </>
                      )}
                      <ActionDrawer label="Détails" title={o.title} description={o.company ?? undefined} triggerClassName="btn btn-ghost btn-sm">
                        <div className="space-y-4 text-sm">
                          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                            <dt className="text-slate-500">Score</dt><dd>{o.scored ? `${displayScore((o as RecommendedOffer).result.total)} / 100` : "indisponible pour le moment"}</dd>
                            {o.domain && <><dt className="text-slate-500">Domaine</dt><dd>{CATEGORY_LABELS[o.domain] ?? o.domain}</dd></>}
                            <dt className="text-slate-500">Lieu</dt><dd>{o.city ?? "Maroc"}{o.duration ? ` · ${o.duration} mois` : ""}</dd>
                            <dt className="text-slate-500">Candidatures</dt><dd>{timeLeft(o.deadline_at)?.label ?? "Sans date limite"}</dd>
                          </dl>
                          {skills.length > 0 && (
                            <div>
                              <p className="eyebrow mb-1">Compétences évaluées</p>
                              <ul className="flex flex-wrap gap-1 text-xs">
                                {skills.map((k) => <li key={k.key} className={`badge ${k.ok ? "badge-green" : "badge-slate"}`}>{k.ok ? "✓" : "✗"} {k.label}{k.required ? "" : " (souhaitable)"}</li>)}
                              </ul>
                            </div>
                          )}
                          <Link href={`/student/offers/${o.id}`} className="btn btn-secondary btn-sm">Voir l&apos;offre complète</Link>
                        </div>
                      </ActionDrawer>
                    </div>
                  </div>
                }
              />
            </li>
          );
        })}
        {!list.length && (
          <li className="lg:col-span-2">
            <EmptyState
              title={tab === "applied" ? "Aucune candidature envoyée" : tab === "role" && !role ? "Choisis ton poste PFE ci-dessus" : `Aucune offre publiée${domain ? " dans ce domaine" : ""}`}
              action={tab !== "all" ? <Link href="/student/offers" className="btn btn-secondary btn-sm">Toutes les offres</Link> : undefined} />
          </li>
        )}
      </ul>
    </div>
  );
}
