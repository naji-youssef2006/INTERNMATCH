import { StatusBadge } from "@/components/ui";
import { TrustPills } from "@/components/TrustPills";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCompany } from "@/lib/company/server";
import { filterCandidates, loadRankedCandidates, STATUS_LABELS } from "@/lib/company/candidates";
import { loadOfferRules } from "@/lib/scoring/load";
import { displayScore } from "@/lib/scoring/engine";
import { CATEGORY_LABELS } from "@/lib/certifications/labels";
import { ScoreBar } from "@/components/ScoreBar";
import { admitApplications, recomputeOfferAction, sendSelectionEmail } from "@/app/company/actions";
import { LiveRefresh } from "@/components/LiveRefresh";
import { Countdown } from "@/components/Countdown";
import { DEFAULT_BODY, DEFAULT_SUBJECT, firstName, renderSubject, renderTemplate, TEMPLATE_VARS } from "@/lib/email";

const CAT_FR = { projects: "Projets", certifications: "Certifications", experiences: "Expériences" } as const;
const emailProviderConfigured = () => Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);

export const dynamic = "force-dynamic";

const TIE: Record<string, string> = { projects: "départagé par le score Projets", certifications: "départagé par le score Certifications", applied_at: "départagé par la date de candidature" };

type SP = { admitted?: string; emailed?: string; sent?: string; error?: string; trust?: string; min?: string; city?: string; inst?: string; cat?: string; skill?: string; status?: string; anon?: string; recomputed?: string };

export default async function CandidatesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { supabase, company } = await requireCompany(`/company/offers/${id}/candidates`);
  const { data: offer } = await supabase.from("pfe_offers").select("*").eq("id", id).eq("company_id", company!.id).maybeSingle();
  if (!offer) notFound();

  const [all, rules, outbox] = await Promise.all([
    loadRankedCandidates(supabase, id),
    loadOfferRules(supabase, id),
    // Tolérant avant la migration 0010.
    supabase.from("email_outbox").select("id, to_email, subject, body, status, provider, created_at").eq("offer_id", id).order("created_at", { ascending: false }).limit(20),
  ]);
  const accepted = all.filter((r) => r.status === "accepted");
  const preview = accepted[0] ?? all[0];
  const previewVars = preview ? { prenom: firstName(preview.fullName), nom: preview.fullName, offre: offer.title, entreprise: company!.name, score: preview.score ? displayScore(preview.score.total) : "", rang: String(preview.rank) } : null;
  const min = sp.min ? Number(sp.min) : null;
  const rows = filterCandidates(all, {
    minScore: Number.isFinite(min) ? min : null, city: sp.city || null, institutionId: sp.inst || null,
    certCategory: sp.cat || null, provenSkill: sp.skill || null, status: sp.status || null,
    minTrust: sp.trust ? Number(sp.trust) : null,
  });
  const totals = all.map((x) => x.score?.total ?? 0);
  const anon = sp.anon === "1"; // classement anonymisé (option, désactivé par défaut)
  const uniq = <T,>(xs: T[]) => [...new Set(xs)].filter(Boolean) as NonNullable<T>[];
  const cities = uniq(all.map((r) => r.city));
  const insts = new Map(all.filter((r) => r.institutionId).map((r) => [r.institutionId!, r.institution!]));
  const skills = uniq(all.flatMap((r) => r.provenSkills));
  const { data: skillLabels } = skills.length ? await supabase.from("skills").select("skill_id, label").in("skill_id", skills) : { data: [] };
  const label = new Map((skillLabels ?? []).map((x) => [x.skill_id, x.label]));
  const sel = "input w-auto py-1.5";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="eyebrow">Classement · {all.length} candidature{all.length > 1 ? "s" : ""}</p>
          <h1 className="page-title">{offer.title}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2" data-testid="offer-state">
            <StatusBadge status={offer.status} />
            {offer.status === "published" && (offer.deadline_at ? <Countdown deadline={offer.deadline_at} /> : <span className="badge badge-slate">Sans date limite</span>)}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <LiveRefresh offerId={id} />
          <Link href={`/company/offers/${id}`} className="btn btn-secondary btn-sm">Résumé de l&apos;offre</Link>
          <form action={recomputeOfferAction}>
            <input type="hidden" name="offer_id" value={id} />
            <button className="btn btn-secondary btn-sm">Recalculer les scores</button>
          </form>
        </div>
      </div>
      {sp.recomputed && <p role="status" className="alert alert-success">{sp.recomputed} score(s) recalculé(s).</p>}
      {sp.admitted && <p role="status" className="alert alert-success">{sp.admitted} candidat(s) admis.</p>}
      {sp.emailed && <p role="status" className="alert alert-success">{sp.emailed} email(s) traités : {sp.sent ?? 0} envoyé(s), le reste enregistré dans le journal ci-dessous.</p>}
      {sp.error && <p role="alert" className="alert alert-error">{sp.error}</p>}
      <p className="text-xs text-slate-600">
        Le système classe, il ne refuse jamais : chaque décision est prise par une personne et enregistrée.
        L&apos;établissement, le nom, le genre et l&apos;âge n&apos;entrent pas dans le score.
      </p>

      <form className="card flex flex-wrap items-end gap-2 p-3 text-sm">
        <label>Score min. <input name="min" type="number" min={0} max={100} defaultValue={sp.min} className={`${sel} w-20`} /></label>
        <select name="city" defaultValue={sp.city ?? ""} className={sel}><option value="">Toutes villes</option>{cities.map((c) => <option key={c}>{c}</option>)}</select>
        <select name="inst" defaultValue={sp.inst ?? ""} className={sel}><option value="">Tous établissements</option>{[...insts].map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select name="cat" defaultValue={sp.cat ?? ""} className={sel}><option value="">Toute catégorie de certification</option>{Object.entries(CATEGORY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select name="skill" defaultValue={sp.skill ?? ""} className={sel}><option value="">Tout outil prouvé</option>{skills.map((k) => <option key={k} value={k}>{label.get(k) ?? k}</option>)}</select>
        <select name="status" defaultValue={sp.status ?? ""} className={sel}><option value="">Tous statuts</option>{Object.entries(STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <label>Preuve min. <input name="trust" type="number" min={0} max={100} defaultValue={sp.trust} className="input w-20 py-1.5" /> %</label>
        <label className="flex items-center gap-1"><input type="checkbox" name="anon" value="1" defaultChecked={anon} /> Anonymiser</label>
        <button className="btn btn-primary btn-sm">Filtrer</button>
      </form>

      <div className="flex gap-4 text-xs text-slate-600">
        <span><span className="mr-1 inline-block h-2 w-3 bg-blue-600" />Projets {rules.weights.projects} %</span>
        <span><span className="mr-1 inline-block h-2 w-3 bg-emerald-600" />Certifications {rules.weights.certifications} %</span>
        <span><span className="mr-1 inline-block h-2 w-3 bg-amber-500" />Expériences {rules.weights.experiences} %</span>
      </div>

      <ol className="space-y-2" data-testid="ranking">
        {rows.map((r) => (
          <li key={r.applicationId} className="card card-hover space-y-2 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="flex items-center gap-2">
              <input type="checkbox" name="app_ids" value={r.applicationId} form="admit-form" aria-label={`Sélectionner ${anon ? `le candidat ${r.rank}` : r.fullName}`} />
              <Link href={`/company/offers/${id}/candidates/${r.applicationId}${anon ? "?anon=1" : ""}`} className="font-medium text-slate-900 hover:text-brand-600">
                #{r.rank} · {anon ? `Candidat ${r.rank}` : r.fullName}
              </Link>
              </span>
              <span className="text-sm">
                <TrustPills row={r} totals={totals} /><span className="mr-2 text-base font-semibold tabular-nums text-slate-900">{r.score ? displayScore(r.score.total) : "—"}</span><span className="mr-3 text-slate-400">/ 100</span><StatusBadge status={r.status} />
              </span>
            </div>
            {r.score && (
              <ScoreBar weights={rules.weights} s={{ projects: r.score.s_projects, certifications: r.score.s_certifications, experiences: r.score.s_experiences }} />
            )}
            <p className="text-xs text-slate-600">
              {!anon && [r.city, r.institution].filter(Boolean).join(" · ")}
              {r.tieBreak && TIE[r.tieBreak] ? ` · ${TIE[r.tieBreak]}` : ""}
            </p>
            {r.score && (
              <details className="text-xs">
                <summary className="cursor-pointer text-slate-600 hover:text-slate-900">Décomposition de la note</summary>
                <table className="table mt-2 text-xs">
                  <thead><tr><th>Catégorie</th><th>Points</th><th>Maîtrise</th><th>Poids</th><th>Contribution</th></tr></thead>
                  <tbody>
                    {(["projects", "certifications", "experiences"] as const).map((k) => {
                      const s = k === "projects" ? r.score!.s_projects : k === "certifications" ? r.score!.s_certifications : r.score!.s_experiences;
                      const pt = r.points?.[k];
                      return (
                        <tr key={k}>
                          <td>{CAT_FR[k]}</td>
                          <td>{pt ? `${Math.round(pt.obtained * 100) / 100} / ${pt.max}` : "—"}</td>
                          <td>{Math.round(s * 100)} %</td>
                          <td>{rules.weights[k]} %</td>
                          <td className="font-medium">{(rules.weights[k] * s).toFixed(1)} pts</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <Link href={`/company/offers/${id}/candidates/${r.applicationId}${anon ? "?anon=1" : ""}`} className="link mt-1 inline-block">Dossier complet et détail critère par critère →</Link>
              </details>
            )}
          </li>
        ))}
        {!rows.length && <li className="text-sm text-slate-600">Aucun candidat {all.length ? "pour ces filtres" : "pour l'instant"}.</li>}
      </ol>

      <section className="card space-y-3" data-testid="selection">
        <div>
          <h2 className="section-title">Sélection des candidats retenus</h2>
          <p className="muted">Admettez librement les candidats de votre choix (cases cochées ci-dessus), ou les N premiers du classement (hors candidatures refusées). {accepted.length} admis à ce jour.</p>
        </div>
        <form id="admit-form" action={admitApplications} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="offer_id" value={id} />
          <button className="btn btn-primary btn-sm">Admettre la sélection cochée</button>
          <span className="text-xs text-slate-500">ou</span>
          <label className="text-sm">Les <input name="top_n" type="number" min={1} max={1000} placeholder="N" className="input w-20 py-1.5" /> premiers</label>
          <button name="mode" value="top" className="btn btn-secondary btn-sm">Admettre les N premiers</button>
        </form>
      </section>

      <section className="card space-y-3" data-testid="email-editor">
        <div>
          <h2 className="section-title">Email aux candidats admis</h2>
          <p className="muted">
            Variables : {TEMPLATE_VARS.map((v) => `{{${v}}}`).join(", ")}. {emailProviderConfigured() ? "Envoi via Resend." : "Aucun fournisseur configuré : les emails sont enregistrés dans le journal (aperçu ci-dessous), sans envoi."}
          </p>
        </div>
        <form action={sendSelectionEmail} className="space-y-2">
          <input type="hidden" name="offer_id" value={id} />
          <input name="subject" required defaultValue={DEFAULT_SUBJECT} className="input" aria-label="Objet" />
          <textarea name="body" required rows={8} defaultValue={DEFAULT_BODY} className="input font-mono text-xs" aria-label="Message" />
          <button className="btn btn-brand btn-sm" disabled={!accepted.length}>Envoyer aux {accepted.length} candidat(s) admis</button>
        </form>
        {previewVars && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            <p className="eyebrow mb-1">Aperçu pour {anon ? `le candidat ${preview!.rank}` : preview!.fullName}</p>
            <p className="font-medium">{renderSubject(DEFAULT_SUBJECT, previewVars)}</p>
            <pre className="mt-1 whitespace-pre-wrap font-sans">{renderTemplate(DEFAULT_BODY, previewVars)}</pre>
          </div>
        )}
        {(outbox.data ?? []).length > 0 && (
          <div>
            <p className="eyebrow mb-1">Journal des emails (20 derniers)</p>
            <ul className="space-y-1 text-xs" data-testid="outbox">
              {(outbox.data ?? []).map((m) => (
                <li key={m.id}>
                  <details>
                    <summary className="cursor-pointer">
                      <span className={`badge mr-2 ${m.status === "sent" ? "badge-green" : m.status === "failed" ? "badge-red" : "badge-slate"}`}>{m.status === "sent" ? "envoyé" : m.status === "failed" ? "échec" : "enregistré"}</span>
                      {anon ? "destinataire masqué" : m.to_email} · {m.subject} · {new Date(m.created_at).toLocaleString("fr-MA")}
                    </summary>
                    <pre className="mt-1 whitespace-pre-wrap rounded bg-slate-50 p-2 font-sans">{m.body}</pre>
                  </details>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
