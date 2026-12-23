"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { simulateWhatIfAction, type SimTarget } from "./actions";
import { SearchableSelect } from "@/components/SearchableSelect";
import { PROJECT_KINDS } from "@/lib/profile/schemas";
import type { DetailedWhatIf, Hypothesis } from "@/lib/whatif";
import { CollapsibleSection } from "@/components/ui/CollapsibleSection";
import { InfoPopover } from "@/components/ui/InfoPopover";

type Option = { id: string; label: string };
type Sug = { id: string; title: string; gain?: number; hypothesis: Hypothesis };
type CertOpt = { cert_id: string; name: string; issuer: string };
type SimProject = { key: number; name: string; kind: string; skills: string[]; tasks: string[]; proofTier: 1 | 2 | 3 | 4 };

const fmt = (n: number) => n.toFixed(1).replace(".", ",");
const CAT = { projects: "Projets", certifications: "Certifications", experiences: "Expériences" } as const;
const TIERS = [
  { v: 1, l: "Niveau 1 · dépôt GitHub public, démo ou attestation (100 %)" },
  { v: 2, l: "Niveau 2 · vidéo + architecture (75 %)" },
  { v: 3, l: "Niveau 3 · lien sans preuve complète (45 %)" },
  { v: 4, l: "Niveau 4 · déclaratif (20 %)" },
] as const;

/** Simulateur « Et si... ? » : bac à sable, aucune écriture en base, règles figées de votre candidature. */
export function WhatIfPanel({ applicationId, offerId, suggestions, tools, tasks, catalog, initial, baseScore }: {
  /** Candidature simulée, ou offre sans candidature (mode simulation : rien n'est créé). */
  applicationId?: string | null; offerId?: string | null;
  suggestions: Sug[]; tools: Option[]; tasks: Option[]; catalog: CertOpt[]; initial?: Hypothesis | null; baseScore?: number;
}) {
  const targetKey = applicationId ? `app:${applicationId}` : `offer:${offerId ?? ""}`;
  const [checked, setChecked] = useState<string[]>([]);
  const [certs, setCerts] = useState<string[]>(initial?.certIds ?? []);
  const [projects, setProjects] = useState<SimProject[]>(
    (initial?.projects ?? []).map((p, i) => ({ key: i, name: p.name ?? `Projet simulé ${i + 1}`, kind: p.kind ?? "", skills: p.skills, tasks: p.tasks, proofTier: p.proofTier ?? (p.github ? 1 : 4) })),
  );
  const [result, setResult] = useState<DetailedWhatIf | { error: string } | null>(null);
  const [pending, start] = useTransition();
  const certName = useMemo(() => new Map(catalog.map((c) => [c.cert_id, c.name])), [catalog]);
  const certOptions = useMemo(() => catalog.map((c) => ({ value: c.cert_id, label: c.name, hint: c.issuer })), [catalog]);
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const patch = (key: number, p: Partial<SimProject>) => setProjects((ps) => ps.map((x) => (x.key === key ? { ...x, ...p } : x)));

  const hypothesis = useMemo<Hypothesis>(() => {
    const picked = suggestions.filter((s) => checked.includes(s.id)).map((s) => s.hypothesis);
    return {
      certIds: [...new Set([...picked.flatMap((p) => p.certIds), ...certs])].slice(0, 10),
      projects: [
        ...picked.flatMap((p) => p.projects),
        ...projects.filter((p) => p.skills.length || p.tasks.length).map((p) => ({
          name: p.name || undefined, kind: p.kind || undefined, skills: p.skills, tasks: p.tasks, github: p.proofTier === 1, proofTier: p.proofTier,
        })),
      ].slice(0, 5),
    };
  }, [suggestions, checked, certs, projects]);

  useEffect(() => {
    if (!hypothesis.certIds.length && !hypothesis.projects.length) return setResult(null);
    const target: SimTarget = applicationId ? { applicationId } : { offerId: offerId ?? "" };
    const t = setTimeout(() => start(async () => setResult(await simulateWhatIfAction(target, hypothesis))), 200);
    return () => clearTimeout(t);
    // targetKey résume applicationId / offerId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, hypothesis]);

  const ok = result && !("error" in result) ? result : null;
  const empty = !checked.length && !certs.length && !projects.length;
  const reset = () => { setChecked([]); setCerts([]); setProjects([]); setResult(null); };
  const custom = certs.length + projects.length;

  return (
    <section id="whatif" className="card scroll-mt-20 space-y-5" data-testid="whatif">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title flex items-center gap-2">Simulateur « Et si... ? »
          <InfoPopover title="Bac à sable">Ajoute virtuellement des certifications et des projets : rien n&apos;est enregistré, le calcul reprend exactement les règles de ta candidature.</InfoPopover>
        </h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={reset} disabled={empty} data-testid="whatif-reset">↺ Réinitialiser</button>
      </div>

      {suggestions.length > 0 && (
        <div className="space-y-2">
          <p className="label">1. Choisis un scénario</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Pistes recommandées">
            {suggestions.map((s) => {
              const on = checked.includes(s.id);
              return (
                <button key={s.id} type="button" aria-pressed={on} onClick={() => setChecked(toggle(checked, s.id))}
                  className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition ${on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-brand-500"}`}>
                  {on ? "✓" : "+"} {s.title}
                  {s.gain != null && <span className={`rounded-full px-1.5 text-xs ${on ? "bg-white/20" : "bg-emerald-50 text-emerald-700"}`}>+{fmt(s.gain)}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <CollapsibleSection className="rounded-lg border border-slate-200 p-3" title={suggestions.length ? "2. Ou personnalise ton scénario" : "Personnalise ton scénario"}
        badge={custom || undefined} defaultOpen={!suggestions.length || custom > 0} openLabel="Personnaliser">
      <div className="space-y-5">
      <div className="space-y-2">
        <p className="label">Certifications hypothétiques</p>
        <SearchableSelect key={certs.length} name="whatif_cert" options={certOptions.filter((o) => !certs.includes(o.value))} placeholder="Ajouter une certification du catalogue (ex. AWS, AZ-900)"
          onChange={(v) => { if (v && !certs.includes(v)) setCerts([...certs, v].slice(0, 10)); }} />
        <div className="flex flex-wrap gap-1">
          {certs.map((c) => (
            <button key={c} type="button" className="badge badge-blue" onClick={() => setCerts(certs.filter((x) => x !== c))} aria-label={`Retirer ${certName.get(c) ?? c}`}>
              {certName.get(c) ?? c} ×
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <p className="label">Projets hypothétiques</p>
          <button type="button" className="btn btn-secondary btn-sm" disabled={projects.length >= 3}
            onClick={() => setProjects([...projects, { key: Date.now(), name: `Projet simulé ${projects.length + 1}`, kind: "", skills: [], tasks: [], proofTier: 1 }])}>
            + Ajouter un projet
          </button>
        </div>
        {projects.map((p) => (
          <div key={p.key} className="space-y-2 rounded-lg border border-slate-200 p-3">
            <div className="grid gap-2 sm:grid-cols-3">
              <input className="input" value={p.name} onChange={(e) => patch(p.key, { name: e.target.value })} aria-label="Nom du projet simulé" />
              <select className="input" value={p.kind} onChange={(e) => patch(p.key, { kind: e.target.value })} aria-label="Domaine du projet">
                <option value="">Domaine (facultatif)</option>
                {PROJECT_KINDS.map((k) => <option key={k}>{k}</option>)}
              </select>
              <select className="input" value={p.proofTier} onChange={(e) => patch(p.key, { proofTier: Number(e.target.value) as SimProject["proofTier"] })} aria-label="Niveau de preuve">
                {TIERS.map((t) => <option key={t.v} value={t.v}>{t.l}</option>)}
              </select>
            </div>
            {tools.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {tools.map((t) => (
                  <button key={t.id} type="button" onClick={() => patch(p.key, { skills: toggle(p.skills, t.id) })}
                    className={`badge ${p.skills.includes(t.id) ? "badge-green" : "badge-slate"}`} aria-pressed={p.skills.includes(t.id)}>
                    {p.skills.includes(t.id) ? "✓ " : "+ "}{t.label}
                  </button>
                ))}
              </div>
            )}
            {tasks.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {tasks.map((t) => (
                  <button key={t.id} type="button" onClick={() => patch(p.key, { tasks: toggle(p.tasks, t.id) })}
                    className={`badge ${p.tasks.includes(t.id) ? "badge-blue" : "badge-slate"}`} aria-pressed={p.tasks.includes(t.id)}>
                    {p.tasks.includes(t.id) ? "✓ " : "+ "}Tâche {t.label}
                  </button>
                ))}
              </div>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setProjects(projects.filter((x) => x.key !== p.key))}>Retirer ce projet</button>
          </div>
        ))}
      </div>

      </div>
      </CollapsibleSection>

      <div className="space-y-4 rounded-lg bg-slate-50 p-4" aria-live="polite">
        {pending && <p className="muted">Calcul...</p>}
        {!pending && !result && <p className="muted">Choisis un scénario : le gain s&apos;affiche immédiatement.</p>}
        {!pending && result && "error" in result && <p className="text-sm text-red-700">{result.error}</p>}
        {!pending && ok && (
          <>
            <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
              <div>
                <p className="eyebrow">Gain</p>
                <p className={`text-3xl font-semibold tabular-nums ${ok.delta > 0 ? "text-emerald-700" : ""}`} data-testid="whatif-delta">{ok.delta >= 0 ? "+" : ""}{fmt(ok.delta)} pts</p>
              </div>
              <div><p className="eyebrow">Score</p><p className="text-xl font-semibold tabular-nums">{baseScore != null ? <span className="text-slate-400">{fmt(baseScore)} → </span> : null}<span data-testid="whatif-score">{fmt(ok.score)}</span><span className="text-sm text-slate-400">/100</span></p></div>
              <div><p className="eyebrow">Rang</p><p className="text-xl font-semibold">{ok.rankBefore}<sup>e</sup> → {ok.rankAfter}<sup>e</sup> <span className="text-sm font-normal text-slate-500">sur {ok.cohortSize}</span></p></div>
              <div><p className="eyebrow">Indice de preuve</p><p className="text-sm font-medium">{Math.round(ok.trustBefore)} % → {Math.round(ok.trustAfter)} %</p></div>
            </div>
            <CollapsibleSection className="rounded-lg border border-slate-200 bg-white p-3" title="Détail du calcul" openLabel="Voir">
            <div className="space-y-4">
            <table className="table text-xs">
              <thead><tr><th>Catégorie</th><th>Points</th><th>Contribution avant</th><th>Après</th><th>Gain</th></tr></thead>
              <tbody>
                {ok.categories.map((c) => (
                  <tr key={c.category}>
                    <td>{CAT[c.category]}</td>
                    <td>{fmt(c.pointsBefore)} → {fmt(c.pointsAfter)} / {fmt(c.max)}</td>
                    <td>{fmt(c.before)}</td>
                    <td>{fmt(c.after)}</td>
                    <td className={c.after > c.before ? "font-medium text-emerald-700" : ""}>{c.after - c.before >= 0 ? "+" : ""}{fmt(c.after - c.before)}</td>
                  </tr>
                ))}
                {(ok.adjustmentBefore !== 0 || ok.adjustmentAfter !== 0) && (
                  <tr><td colSpan={2}>Stratégie de l&apos;offre</td><td>{fmt(ok.adjustmentBefore)}</td><td>{fmt(ok.adjustmentAfter)}</td><td>{fmt(ok.adjustmentAfter - ok.adjustmentBefore)}</td></tr>
                )}
              </tbody>
            </table>
            {ok.marginal.length > 0 && (
              <div>
                <p className="eyebrow mb-1">Gains marginaux (chaque élément seul), du plus rentable au moins rentable</p>
                <ol className="space-y-1 text-sm" data-testid="marginal">
                  {ok.marginal.map((m, i) => (
                    <li key={m.key} className="flex justify-between gap-2">
                      <span>{i === 0 && ok.marginal.length > 1 ? "★ " : ""}{m.label}</span>
                      <span className="tabular-nums">+{fmt(m.gain)} pts</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            </div>
            </CollapsibleSection>
          </>
        )}
      </div>
    </section>
  );
}
