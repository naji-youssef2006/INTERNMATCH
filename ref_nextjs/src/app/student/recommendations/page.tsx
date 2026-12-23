import Link from "next/link";
import { requireStudent } from "@/lib/profile/server";
import { cachedOfferContexts } from "@/lib/cached";
import { toMarketOffers } from "@/lib/recommendations";
import { buildRoleRecommendations } from "@/lib/roles";
import { ROLE_IDS, ROLE_LABELS, isRoleId, type RoleId } from "@/lib/roles-catalog";
import { encodeHypothesis, type Hypothesis } from "@/lib/whatif";
import { CATEGORY_LABELS } from "@/lib/certifications/labels";
import { CoachPanel } from "@/components/CoachPanel";
import { EmptyState } from "@/components/ui";
import { ActionDrawer } from "@/components/ui/ActionDrawer";
import { CollapsibleSection } from "@/components/ui/CollapsibleSection";
import { InfoPopover } from "@/components/ui/InfoPopover";

export const dynamic = "force-dynamic";
const fmt = (n: number) => n.toFixed(1).replace(".", ",");
const STATUS_BADGE: Record<string, string> = { "En forte hausse": "badge-green", "Émergent": "badge-blue", "Priorité stable": "badge-slate", "En baisse": "badge-red" };

type CatRow = { cert_id: string; name: string; issuer_id: string; category_id: string; default_tier: number; level: string | null; certification_issuers: { name: string } | null };

function Steps({ step }: { step: 1 | 2 | 3 }) {
  const items = ["Choisis ton poste PFE", "Découvre les certifications et projets ciblés", "Simule ton gain en 1 clic"];
  return (
    <ol className="grid gap-2 sm:grid-cols-3" aria-label="Parcours">
      {items.map((label, i) => {
        const n = (i + 1) as 1 | 2 | 3;
        const state = n < step ? "done" : n === step ? "active" : "todo";
        return (
          <li key={label} className={`flex items-center gap-3 rounded-xl border p-3 text-sm ${state === "active" ? "border-brand-500 bg-brand-50" : "border-slate-200 bg-white"}`}>
            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${state === "todo" ? "bg-slate-100 text-slate-500" : "bg-slate-900 text-white"}`}>{state === "done" ? "✓" : n}</span>
            <span className={state === "todo" ? "text-slate-500" : "font-medium text-slate-900"}>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

export default async function RecommendationsPage({ searchParams }: { searchParams: Promise<{ role?: string }> }) {
  const { role: raw } = await searchParams;
  const role: RoleId | null = isRoleId(raw) ? raw : null;
  const { profile, supabase } = await requireStudent("/student/recommendations");

  const chips = (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Choisir un poste PFE">
      {ROLE_IDS.map((id) => (
        <Link key={id} href={`/student/recommendations?role=${id}`} scroll={false} aria-current={role === id ? "true" : undefined}
          className={`rounded-full border px-4 py-2 text-sm font-medium transition ${role === id ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-brand-500"}`}>
          {ROLE_LABELS[id].fr}
        </Link>
      ))}
    </div>
  );

  const header = (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="eyebrow">Espace étudiant</p>
        <h1 className="page-title flex items-center gap-3">Coach & Recommandations
          <InfoPopover label="Comment ça marche ?" title="Recommandations ciblées">Choisis le poste PFE visé : le coach analyse les offres de ce poste et ne garde que les certifications, compétences et projets qui augmentent ton score. Chaque gain est calculé avec les règles exactes des offres.</InfoPopover>
        </h1>
      </div>
      <Steps step={role ? 2 : 1} />
    </div>
  );

  if (!role) {
    return (
      <div className="space-y-6">
        {header}
        <CoachPanel syncRoleToUrl />
        <section className="card space-y-4 p-6 text-center" data-testid="role-welcome">
          <h2 className="text-lg font-semibold">Quel poste PFE vises-tu ?</h2>
          <p className="muted">Un clic, ou écris-le au coach (ex. « je veux un stage en IA »).</p>
          <div className="flex justify-center">{chips}</div>
        </section>
      </div>
    );
  }

  const [ctx, { data: held }] = await Promise.all([
    cachedOfferContexts(profile.id, true),
    supabase.from("student_certifications").select("cert_id").eq("student_id", profile.id),
  ]);
  const categories = [...new Set(ctx.offers.flatMap((o) => o.rules.certifications.categories))];
  const { data: catalog } = categories.length
    ? await supabase.from("certification_catalog").select("cert_id, name, issuer_id, category_id, default_tier, level, certification_issuers(name)")
      .in("category_id", categories).lte("default_tier", 2).eq("status", "actif").eq("review_status", "validated").order("default_tier").order("name").limit(400)
    : { data: [] };
  const reco = buildRoleRecommendations({
    role, candidate: ctx.candidate, cfg: ctx.cfg,
    offers: ctx.offers.map((o) => ({ ...toMarketOffers([o])[0], company: o.company, total: o.result.total })),
    heldCertIds: (held ?? []).map((h) => h.cert_id).filter(Boolean) as string[],
    catalog: ((catalog ?? []) as unknown as CatRow[]).map((c) => ({ ...c, issuer: c.certification_issuers?.name ?? null })),
  });

  // Simulation sur tout le marché (aucune candidature requise) ; le rang précis reste disponible depuis une candidature.
  const Simulate = ({ h, gain }: { h: Hypothesis; gain: number }) => (
    <Link href={`/student/simulator?sim=${encodeHypothesis(h)}`} className="btn btn-primary btn-sm" title={`+${fmt(gain)} pts estimés : choisis ensuite le poste postulé à simuler`}>
      Simuler
    </Link>
  );

  const scope = reco.mode === "exact" ? `${reco.totalOffers} offre(s) ouverte(s) correspondent à ce poste.`
    : reco.mode === "closest" ? `Peu d'offres portent exactement ce nom : analyse sur les ${reco.totalOffers} offre(s) les plus proches.`
      : "Aucune offre ouverte ne correspond encore à ce poste : priorités générales du marché affichées.";

  return (
    <div className="space-y-6">
      {header}
      <CoachPanel initialRole={role} syncRoleToUrl />
      <div className="space-y-2">
        {chips}
        <p className="text-sm text-slate-600" data-testid="role-scope"><span className="font-semibold text-slate-900">{ROLE_LABELS[role].fr}</span> · {scope}</p>
      </div>

      {!reco.totalOffers ? <EmptyState title="Aucune offre ouverte à analyser pour l'instant" /> : (
        <>
          <section className="space-y-3" data-testid="role-skills">
            <h2 className="section-title">Compétences clés du poste</h2>
            <ul className="flex flex-wrap gap-2">
              {reco.keySkills.map((s) => (
                <li key={s.skill_id} className={`rounded-full border px-3 py-1.5 text-sm ${s.coverage.has && (s.coverage.proofTier ?? 1) <= 2 ? "border-emerald-200 bg-emerald-50 text-emerald-800" : s.coverage.has ? "border-amber-200 bg-amber-50 text-amber-900" : "border-slate-200 bg-white text-slate-700"}`}
                  title={`${Math.round(s.share * 100)} % des offres du poste · ${s.coverage.text}`}>
                  {s.coverage.has ? "✓" : "+"} {s.label} <span className="text-xs opacity-70">{Math.round(s.share * 100)} %</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="space-y-3" data-testid="role-certs">
            <h2 className="section-title flex items-center gap-2">Certifications recommandées <span className="badge badge-slate">{reco.certifications.length}</span>
              <InfoPopover title="Facultatives">À viser seulement si elles rapportent des points sur les offres de ce poste. Le gain affiché est la moyenne sur les offres améliorées.</InfoPopover>
            </h2>
            {!reco.certifications.length ? <p className="muted">Aucune certification n&apos;augmenterait ton score sur ce poste.</p> : (
              <div className="grid gap-3 md:grid-cols-2">
                {reco.certifications.map((c) => (
                  <article key={c.id} className="card flex flex-col gap-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">{c.cert.name}</p>
                        <p className="truncate text-xs text-slate-500">{c.cert.issuer ?? c.cert.issuer_id}</p>
                      </div>
                      <span className="badge badge-green shrink-0">+{fmt(c.avgGain)} pts</span>
                    </div>
                    <div className="mt-auto flex flex-wrap items-center gap-2">
                      <Simulate h={c.hypothesis} gain={c.avgGain} />
                      <ActionDrawer label="Voir les détails" title={c.cert.name} triggerClassName="btn btn-ghost btn-sm">
                        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
                          <dt className="text-slate-500">Émetteur</dt><dd>{c.cert.issuer ?? c.cert.issuer_id}</dd>
                          <dt className="text-slate-500">Catégorie</dt><dd>{CATEGORY_LABELS[c.cert.category_id] ?? c.cert.category_id}</dd>
                          <dt className="text-slate-500">Effort</dt><dd>{c.effort}</dd>
                          <dt className="text-slate-500">Offres améliorées</dt><dd>{c.offersImproved}</dd>
                          <dt className="text-slate-500">Gain moyen</dt><dd>+{fmt(c.avgGain)} pts</dd>
                          <dt className="text-slate-500">Gain maximal</dt><dd>+{fmt(c.maxGain)} pts</dd>
                        </dl>
                      </ActionDrawer>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-3" data-testid="role-projects">
            <h2 className="section-title flex items-center gap-2">Projets recommandés <span className="badge badge-slate">{reco.projects.length}</span></h2>
            {!reco.projects.length ? <p className="muted">Tes projets couvrent déjà les compétences les plus demandées.</p> : (
              <div className="grid gap-3 md:grid-cols-2">
                {reco.projects.map((p) => (
                  <article key={p.id} className="card flex flex-col gap-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0"><p className="font-semibold text-slate-900">{p.title}</p><p className="text-xs text-slate-500">Effort {p.effort}</p></div>
                      <span className="badge badge-green shrink-0">+{fmt(p.avgGain)} pts</span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {p.skills.slice(0, 3).map((s) => <span key={s.skill_id} className="badge badge-blue">{s.label}</span>)}
                      {p.skills.length > 3 && <span className="badge badge-slate">+{p.skills.length - 3}</span>}
                    </div>
                    <div className="mt-auto flex flex-wrap items-center gap-2">
                      <Simulate h={p.hypothesis} gain={p.avgGain} />
                      <ActionDrawer label="Voir les détails" title={p.title} triggerClassName="btn btn-ghost btn-sm" size="lg">
                        <div className="space-y-4 text-sm">
                          <p className="text-slate-700">{p.scope}</p>
                          <div><p className="eyebrow mb-1">Compétences couvertes</p><div className="flex flex-wrap gap-1">{p.skills.map((s) => <span key={s.skill_id} className="badge badge-blue">{s.label}</span>)}</div></div>
                          {p.tasks.length > 0 && <div><p className="eyebrow mb-1">Tâches</p><div className="flex flex-wrap gap-1">{p.tasks.map((t) => <span key={t.task_id} className="badge badge-slate">{t.label}</span>)}</div></div>}
                          <div><p className="eyebrow mb-1">Livrables (preuve niveau 1)</p><ul className="list-disc space-y-1 pl-5 text-slate-700">{p.deliverables.map((d) => <li key={d}>{d}</li>)}</ul></div>
                          <a href="/student/profile?add=project" className="btn btn-secondary btn-sm">+ Ajouter ce projet à mon profil</a>
                        </div>
                      </ActionDrawer>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {reco.trends.length > 0 && (
            <CollapsibleSection title="Ce qui monte pour ce poste" badge={reco.trends.slice(0, 3).length} testId="role-trends"
              summary={reco.trends.slice(0, 3).map((t) => t.label).join(" · ")}>
              <ul className="grid gap-2 md:grid-cols-3">
                {reco.trends.slice(0, 3).map((t) => (
                  <li key={`${t.kind}:${t.key}`} className="rounded-lg border border-slate-100 p-3 text-sm">
                    <div className="flex items-center justify-between gap-2"><span className="font-medium">{t.label}</span><span className={`badge ${STATUS_BADGE[t.status]}`}>{t.status}</span></div>
                    <p className={`mt-1 text-xs font-medium ${t.coverage.has ? "text-emerald-700" : "text-amber-800"}`}>{t.coverage.text}</p>
                  </li>
                ))}
              </ul>
            </CollapsibleSection>
          )}

          <CollapsibleSection title={`Feuille de route ${ROLE_LABELS[role].fr}`} badge={`${reco.roadmap.length} étapes`}>
            <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">{reco.roadmap.map((r) => <li key={r.fr}>{r.fr}</li>)}</ol>
          </CollapsibleSection>
        </>
      )}
    </div>
  );
}
