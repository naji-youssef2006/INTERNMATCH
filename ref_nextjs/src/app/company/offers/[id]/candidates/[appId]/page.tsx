import Link from "next/link";
import { notFound } from "next/navigation";
import { StatusBadge } from "@/components/ui";
import { TrustPills } from "@/components/TrustPills";
import { ScoreBar } from "@/components/ScoreBar";
import { requireCompany } from "@/lib/company/server";
import { loadCandidateDossier, loadRankedCandidates, STATUS_LABELS } from "@/lib/company/candidates";
import { loadOfferRules } from "@/lib/scoring/load";
import { displayScore } from "@/lib/scoring/engine";
import { projectProofTier } from "@/lib/scoring/proof";
import { durationMonths } from "@/lib/profile/completeness";
import { CATEGORY_LABELS, LEVEL_LABELS, type Level } from "@/lib/certifications/labels";
import { POSITION_TYPE_LABELS } from "@/lib/profile/schemas";
import { decideApplication } from "@/app/company/actions";

export const dynamic = "force-dynamic";

const CAT = { projects: "Projets", certifications: "Certifications", experiences: "Expériences" } as const;
const EV: Record<string, string> = { proven: "prouvé", link: "lien fourni", declared: "déclaré", failed: "échec de vérification" };
const MODE: Record<string, string> = { standard: "Standard (pondération directe)", balanced: "Polyvalent / Équilibré", specialist: "Spécialiste / Profil de pointe" };
const ACTIONS = [
  { d: "shortlisted", l: "Présélectionner" }, { d: "interview", l: "Mettre en entretien" },
  { d: "accepted", l: "Admettre" }, { d: "submitted", l: "Remettre à « reçue »" },
] as const;
const fmt = (n: number) => (Math.round(n * 100) / 100).toString().replace(".", ",");
const safeUrl = (u: unknown) => (typeof u === "string" && /^https?:\/\//.test(u) ? u : null);
const ExtLink = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="link break-all">{children}</a>
);

export default async function CandidateDetailPage({
  params, searchParams,
}: { params: Promise<{ id: string; appId: string }>; searchParams: Promise<{ error?: string; anon?: string }> }) {
  const { id, appId } = await params;
  const sp = await searchParams;
  const { supabase, company } = await requireCompany(`/company/offers/${id}/candidates/${appId}`);
  const { data: offer } = await supabase.from("pfe_offers").select("id, title").eq("id", id).eq("company_id", company!.id).maybeSingle();
  if (!offer) notFound();
  const [rows, rules, history] = await Promise.all([
    loadRankedCandidates(supabase, id),
    loadOfferRules(supabase, id),
    supabase.from("human_decisions").select("decision, reason, created_at").eq("application_id", appId).order("created_at", { ascending: false }),
  ]);
  const r = rows.find((x) => x.applicationId === appId);
  if (!r) notFound();
  const anon = sp.anon === "1";
  const d = await loadCandidateDossier(supabase, r.studentId);
  const L = (k: string) => d.labels[k] ?? k;
  const sOf = (k: keyof typeof CAT) => (k === "projects" ? r.score?.s_projects : k === "certifications" ? r.score?.s_certifications : r.score?.s_experiences) ?? 0;

  return (
    <div className="space-y-5">
      <Link href={`/company/offers/${id}/candidates${anon ? "?anon=1" : ""}`} className="link text-sm">← Classement</Link>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="eyebrow">Dossier candidat · {offer.title}</p>
          <h1 className="page-title">#{r.rank} sur {rows.length} · {anon ? `Candidat ${r.rank}` : r.fullName}</h1>
        </div>
        <span data-testid="status" className="flex items-center gap-2"><TrustPills row={r} totals={rows.map((x) => x.score?.total ?? 0)} /><StatusBadge status={r.status} /></span>
      </div>
      {sp.error && <p role="alert" className="alert alert-error">{sp.error}</p>}

      {/* Décomposition de la note */}
      {r.score ? (
        <section className="card space-y-4" data-testid="score-breakdown">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="section-title">Décomposition de la note</h2>
            <p><span className="text-2xl font-semibold tabular-nums">{displayScore(r.score.total)}</span><span className="text-slate-400"> / 100</span></p>
          </div>
          <ScoreBar weights={rules.weights} s={{ projects: r.score.s_projects, certifications: r.score.s_certifications, experiences: r.score.s_experiences }} />
          <table className="table text-sm">
            <thead><tr><th>Catégorie</th><th>Points</th><th>Maîtrise</th><th>Pondération</th><th>Contribution</th></tr></thead>
            <tbody>
              {(Object.keys(CAT) as (keyof typeof CAT)[]).map((k) => {
                const pt = r.points?.[k];
                return (
                  <tr key={k}>
                    <td>{CAT[k]}</td>
                    <td>{pt ? `${fmt(pt.obtained)} / ${fmt(pt.max)}` : "—"}</td>
                    <td>{Math.round(sOf(k) * 100)} %</td>
                    <td>{rules.weights[k]} %</td>
                    <td className="font-medium">{fmt(rules.weights[k] * sOf(k))} pts</td>
                  </tr>
                );
              })}
              <tr>
                <td colSpan={4}>Stratégie : {MODE[r.strategy?.profile_mode ?? "standard"] ?? r.strategy?.profile_mode}</td>
                <td className="font-medium">{r.strategy && r.strategy.adjustment !== 0 ? `${r.strategy.adjustment > 0 ? "+" : ""}${fmt(r.strategy.adjustment)} pts` : "0 pt"}</td>
              </tr>
            </tbody>
          </table>
          <p className="text-xs text-slate-500">
            Indice de preuve : {r.trustScore != null ? `${Math.round(r.trustScore)} %` : "—"} (part de la note issue de preuves vérifiées) ·
            calculé le {new Date(r.score.computed_at).toLocaleString("fr-MA")} · moteur {r.score.engine_version}
          </p>
          {(Object.keys(CAT) as (keyof typeof CAT)[]).map((k) => {
            const items = r.breakdown.filter((b) => b.category === k);
            if (!items.length) return null;
            return (
              <details key={k} open={k === "projects"}>
                <summary className="cursor-pointer text-sm font-medium">Détail {CAT[k]} ({items.length} critère{items.length > 1 ? "s" : ""})</summary>
                <table className="table mt-1 text-xs">
                  <tbody>
                    {items.map((b, i) => (
                      <tr key={i}>
                        <td className="py-1">{b.points_obtained > 0 ? "✓" : "✗"}</td>
                        <td>{b.reason}</td>
                        <td className="text-right">{fmt(b.points_obtained)} / {fmt(b.points_possible)}</td>
                        <td className="pl-2 text-slate-500">{b.evidence ? EV[b.evidence] : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            );
          })}
        </section>
      ) : <p className="text-sm">Score non encore calculé.</p>}

      {/* Dossier complet */}
      <div className="grid gap-4 lg:grid-cols-2" data-testid="dossier">
        <section className="card space-y-1 text-sm">
          <h2 className="section-title mb-2">Profil et formation</h2>
          {!anon && d.profile && (
            <p>{d.profile.full_name} · <a className="link" href={`mailto:${d.profile.email}`}>{d.profile.email}</a>{d.profile.phone ? ` · ${d.profile.phone}` : ""}{d.profile.city ? ` · ${d.profile.city}` : ""}</p>
          )}
          <p>{[d.student?.study_level, d.student?.field, d.student?.graduation_year ? `diplôme ${d.student.graduation_year}` : null].filter(Boolean).join(" · ") || "Formation non renseignée"}</p>
          {!anon && <p className="text-slate-600">{d.student?.institutions?.nom ?? d.student?.institution_free_text ?? "Établissement non renseigné"}</p>}
          {!anon && d.student?.github_username && <p>GitHub : <ExtLink href={`https://github.com/${d.student.github_username}`}>@{d.student.github_username}</ExtLink></p>}
        </section>

        <section className="card space-y-2 text-sm">
          <h2 className="section-title">Certifications ({d.certifications.length})</h2>
          {!d.certifications.length && <p className="muted">Aucune certification (facultatif).</p>}
          <ul className="space-y-1">
            {d.certifications.map((c) => {
              const cat = c.certification_catalog;
              const v = safeUrl(c.verification_url);
              return (
                <li key={c.id}>
                  <span className="font-medium">{cat?.name ?? c.raw_name}</span>
                  <span className="text-xs text-slate-500">
                    {" "}· {cat?.certification_issuers?.name ?? c.raw_issuer ?? "émetteur inconnu"}
                    {cat ? ` · ${CATEGORY_LABELS[cat.category_id] ?? cat.category_id}` : ""}
                    {cat?.level ? ` · ${LEVEL_LABELS[cat.level as Level] ?? cat.level}` : ""}
                    {cat ? ` · niveau de points ${cat.default_tier}` : ""}
                    {c.review_status === "pending_review" ? " · en attente de validation" : ""}
                    {c.expires_at && new Date(c.expires_at) < new Date() ? " · expirée" : ""}
                  </span>
                  {v && <> · <ExtLink href={v}>badge</ExtLink></>}
                </li>
              );
            })}
          </ul>
        </section>

        <section className="card space-y-3 text-sm lg:col-span-2">
          <h2 className="section-title">Expériences ({d.experiences.length})</h2>
          {!d.experiences.length && <p className="muted">Aucune expérience déclarée.</p>}
          {d.experiences.map((e) => {
            const months = durationMonths((e.start_date as string) ?? null, (e.end_date as string) ?? null);
            return (
              <div key={e.id as string} className="border-l-2 border-slate-200 pl-3">
                <p className="font-medium">{[e.position, e.company_name].filter(Boolean).join(" · ")}</p>
                <p className="text-xs text-slate-500">
                  {[e.position_type ? POSITION_TYPE_LABELS[e.position_type as keyof typeof POSITION_TYPE_LABELS] : null, e.sector,
                    e.start_date ? `${e.start_date} → ${e.end_date ?? "en cours"}` : null, months !== null ? `${months} mois` : null].filter(Boolean).join(" · ")}
                </p>
                {((e.missions as string[]) ?? []).length > 0 && <p className="text-xs">Missions : {(e.missions as string[]).map(L).join(", ")}</p>}
              </div>
            );
          })}
        </section>

        <section className="card space-y-3 text-sm lg:col-span-2">
          <h2 className="section-title">Projets et preuves ({d.projects.length})</h2>
          {!d.projects.length && <p className="muted">Aucun projet.</p>}
          {d.projects.map((p) => {
            const proof = projectProofTier(p as Parameters<typeof projectProofTier>[0]);
            const evidence = (p.project_evidence as { skill_id: string; signal_detail: string | null }[]) ?? [];
            const proven = new Set(evidence.map((x) => x.skill_id));
            const links = ([["Dépôt", p.source_url], ["Démo", p.demo_url], ["Vidéo", p.video_url]] as [string, unknown][])
              .map(([k, u]) => [k, safeUrl(u)] as [string, string | null]).filter(([, u]) => u);
            return (
              <div key={p.id as string} className="rounded-lg border border-slate-100 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">{p.name as string}{p.kind ? <span className="text-xs text-slate-500"> · {p.kind as string}</span> : null}</p>
                  <span className={`badge ${proof.tier === 1 ? "badge-green" : proof.tier === 2 ? "badge-blue" : "badge-slate"}`}>Preuve niveau {proof.tier} · {Math.round(proof.confidence * 100)} %</span>
                </div>
                {typeof p.description === "string" && p.description && <p className="mt-1 text-slate-700">{p.description}</p>}
                {p.is_team_project ? <p className="text-xs">Projet d&apos;équipe · rôle : {(p.role_text as string) || "non précisé"}</p> : null}
                {links.length > 0 && <p className="mt-1 flex flex-wrap gap-3 text-xs">{links.map(([k, u]) => <span key={k}>{k} : <ExtLink href={u!}>{u}</ExtLink></span>)}</p>}
                {typeof p.attestation_ref === "string" && p.attestation_ref && <p className="text-xs">Attestation : {p.attestation_ref}</p>}
                {typeof p.architecture === "string" && p.architecture && <details className="text-xs"><summary className="cursor-pointer">Architecture technique</summary><p className="mt-1 whitespace-pre-line">{p.architecture}</p></details>}
                <ul className="mt-2 flex flex-wrap gap-1 text-xs">
                  {[...new Set([...proven, ...((p.declared_skills as string[]) ?? [])])].map((s) => (
                    <li key={s} className={`badge ${proven.has(s) ? "badge-green" : "badge-slate"}`}>{proven.has(s) ? "✓ " : ""}{L(s)}{proven.has(s) ? "" : " (déclaré)"}</li>
                  ))}
                </ul>
                {((p.declared_tasks as string[]) ?? []).length > 0 && <p className="mt-1 text-xs text-slate-600">Tâches : {(p.declared_tasks as string[]).map(L).join(", ")}</p>}
              </div>
            );
          })}
        </section>
      </div>

      <section className="card space-y-3">
        <h2 className="section-title">Décision</h2>
        <div className="flex flex-wrap gap-2">
          {ACTIONS.filter((a) => a.d !== r.status).map((a) => (
            <form key={a.d} action={decideApplication}>
              <input type="hidden" name="application_id" value={appId} />
              <input type="hidden" name="decision" value={a.d} />
              <button className={`btn btn-sm ${a.d === "accepted" ? "btn-primary" : "btn-secondary"}`}>{a.l}</button>
            </form>
          ))}
        </div>
        {r.status !== "rejected" && (
          <form action={decideApplication} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="application_id" value={appId} />
            <input type="hidden" name="decision" value="rejected" />
            <input name="reason" required minLength={3} placeholder="Motif du refus (obligatoire)" className="input min-w-64 flex-1 py-1.5" />
            <button className="btn btn-danger btn-sm">Refuser</button>
          </form>
        )}
        <ul className="text-xs text-slate-600" data-testid="history">
          {(history.data ?? []).map((h, i) => (
            <li key={i}>{new Date(h.created_at).toLocaleString("fr-MA")} · {STATUS_LABELS[h.decision] ?? h.decision}{h.reason ? ` · ${h.reason}` : ""}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
