"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useTransition } from "react";
import { simulateMarketAction } from "./actions";
import { SearchableSelect } from "@/components/SearchableSelect";
import { InfoPopover } from "@/components/ui/InfoPopover";
import { tierLabel, type MarketSimResult, type OfferImpact } from "@/lib/market-sim";
import type { Hypothesis } from "@/lib/whatif";

type Preset = { id: string; title: string; gain: number; hypothesis: Hypothesis };
type Opt = { id: string; label: string; share?: number };
type CertOpt = { cert_id: string; name: string; issuer: string };
type Tier = 1 | 2 | 3 | 4;

const fmt = (n: number) => n.toFixed(1).replace(".", ",");
const signed = (n: number) => `${n >= 0 ? "+" : ""}${fmt(n)}`;
const TIERS: { v: Tier; l: string; hint: string }[] = [
  { v: 1, l: "Niveau 1", hint: "dépôt GitHub public, démo ou attestation (100 %)" },
  { v: 2, l: "Niveau 2", hint: "vidéo + architecture (75 %)" },
  { v: 3, l: "Niveau 3", hint: "lien sans preuve complète (45 %)" },
  { v: 4, l: "Niveau 4", hint: "déclaratif (20 %)" },
];
const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
const chip = (on: boolean) => `rounded-full border px-3 py-1.5 text-sm transition ${on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-brand-500"}`;

function OfferRow({ o, focus }: { o: OfferImpact; focus: boolean }) {
  const [open, setOpen] = useState(focus && o.criteria.length > 0);
  const up = o.tierAfter > o.tierBefore;
  return (
    <li className={`rounded-lg border p-3 ${focus ? "border-brand-500 bg-brand-50/40" : "border-slate-200 bg-white"}`} data-testid="sim-offer">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <Link href={`/student/offers/${o.id}`} className="block truncate text-sm font-medium text-slate-900 hover:text-brand-600">{o.title}</Link>
          <p className="truncate text-xs text-slate-500">{o.company ?? "Entreprise"}{focus ? " · offre sélectionnée" : ""}</p>
        </div>
        <div className="flex items-center gap-2 text-sm tabular-nums">
          <span className="text-slate-500">{fmt(o.before)}</span><span aria-hidden>→</span><span className="font-semibold">{fmt(o.after)}</span><span className="text-xs text-slate-400">/100</span>
          <span className={`badge ${o.delta > 0 ? "badge-green" : "badge-slate"}`}>{signed(o.delta)} pts</span>
          {up && <span className="badge badge-blue" title={`${tierLabel(o.tierBefore)} → ${tierLabel(o.tierAfter)}`}>↑ {tierLabel(o.tierAfter)}</span>}
          {o.criteria.length > 0 && (
            <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>Pourquoi ?</button>
          )}
        </div>
      </div>
      {open && (
        <ul className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs" data-testid="sim-criteria">
          {o.criteria.map((c) => (
            <li key={`${c.criterion}:${c.key}`} className="flex justify-between gap-3">
              <span className="min-w-0">✓ {c.label} <span className="text-slate-500">({fmt(c.pointsBefore)} → {fmt(c.pointsAfter)} / {fmt(c.pointsPossible)} pt)</span></span>
              <span className="shrink-0 font-medium text-emerald-700 tabular-nums">+{fmt(c.gain)}</span>
            </li>
          ))}
          {Math.abs(o.strategyDelta) > 1e-9 && (
            <li className="flex justify-between gap-3 text-slate-500"><span>Stratégie de l&apos;offre (profil polyvalent / spécialiste)</span><span className="tabular-nums">{signed(o.strategyDelta)}</span></li>
          )}
        </ul>
      )}
    </li>
  );
}

/** Simulateur sur tout le marché : scénario en 1 clic ou personnalisé, gain chiffré immédiat, réinitialisation. */
export function MarketSimPanel({ presets, skills, tasks, catalog, initial, focusOfferId }: {
  presets: Preset[]; skills: Opt[]; tasks: Opt[]; catalog: CertOpt[]; initial?: Hypothesis | null; focusOfferId?: string | null;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [certs, setCerts] = useState<string[]>(initial?.certIds ?? []);
  const [sk, setSk] = useState<string[]>(initial?.projects.flatMap((p) => p.skills) ?? []);
  const [tk, setTk] = useState<string[]>(initial?.projects.flatMap((p) => p.tasks) ?? []);
  const [tier, setTier] = useState<Tier>((initial?.projects[0]?.proofTier ?? (initial?.projects[0]?.github === false ? 4 : 1)) as Tier);
  const [showAll, setShowAll] = useState(false);
  const [result, setResult] = useState<MarketSimResult | { error: string } | null>(null);
  const [pending, start] = useTransition();
  const certName = useMemo(() => new Map(catalog.map((c) => [c.cert_id, c.name])), [catalog]);
  const certOptions = useMemo(() => catalog.map((c) => ({ value: c.cert_id, label: c.name, hint: c.issuer })), [catalog]);
  const skillLabel = useMemo(() => new Map(skills.map((s) => [s.id, s.label])), [skills]);

  const hypothesis = useMemo<Hypothesis>(() => {
    const ps = presets.filter((p) => picked.includes(p.id)).map((p) => p.hypothesis);
    const custom = sk.length || tk.length ? [{ name: "Projet simulé", skills: sk.slice(0, 20), tasks: tk.slice(0, 20), github: tier === 1, proofTier: tier }] : [];
    return {
      certIds: [...new Set([...ps.flatMap((p) => p.certIds), ...certs])].slice(0, 10),
      projects: [...ps.flatMap((p) => p.projects), ...custom].slice(0, 5),
    };
  }, [presets, picked, certs, sk, tk, tier]);
  const empty = !hypothesis.certIds.length && !hypothesis.projects.length;

  useEffect(() => {
    if (empty) { setResult(null); return; }
    const t = setTimeout(() => start(async () => setResult(await simulateMarketAction(hypothesis))), 200);
    return () => clearTimeout(t);
  }, [hypothesis, empty]);

  const reset = () => { setPicked([]); setCerts([]); setSk([]); setTk([]); setTier(1); setResult(null); setShowAll(false); };
  const ok = result && !("error" in result) ? result : null;
  const ordered = ok ? [...ok.offers].sort((a, b) => Number(b.id === focusOfferId) - Number(a.id === focusOfferId)) : [];
  const visible = showAll ? ordered : ordered.slice(0, 6);
  // Skills injectés par une recommandation mais absents de la liste proposée : affichés quand même.
  const skillOpts: Opt[] = [...skills, ...sk.filter((s) => !skillLabel.has(s)).map((id) => ({ id, label: id }))];

  return (
    <section className="card space-y-5" data-testid="market-sim">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title flex items-center gap-2">Simuler sur tout le marché
          <InfoPopover title="Comment c'est calculé ?">Chaque offre ouverte est recalculée avec le même moteur que le classement RH, avant et après ton ajout. Aucune candidature n&apos;est nécessaire et rien n&apos;est enregistré.</InfoPopover>
        </h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={reset} disabled={empty} data-testid="market-sim-reset">↺ Réinitialiser</button>
      </div>

      {presets.length > 0 && (
        <div className="space-y-2">
          <p className="label">1. Choisis un scénario</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Scénarios recommandés">
            {presets.map((p) => {
              const on = picked.includes(p.id);
              return (
                <button key={p.id} type="button" aria-pressed={on} onClick={() => setPicked(toggle(picked, p.id))} className={`flex items-center gap-2 ${chip(on)}`}>
                  {on ? "✓" : "+"} {p.title}
                  <span className={`rounded-full px-1.5 text-xs ${on ? "bg-white/20" : "bg-emerald-50 text-emerald-700"}`}>+{fmt(p.gain)} moy.</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="space-y-4 rounded-lg border border-slate-200 p-4">
        <p className="label">{presets.length ? "2. Ou compose ton scénario" : "Compose ton scénario"}</p>
        {skillOpts.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-600">Compétences d&apos;un nouveau projet (les plus demandées que tu n&apos;as pas)</p>
            <div className="flex flex-wrap gap-1.5">
              {skillOpts.map((s) => (
                <button key={s.id} type="button" aria-pressed={sk.includes(s.id)} onClick={() => setSk(toggle(sk, s.id))}
                  className={`badge ${sk.includes(s.id) ? "badge-green" : "badge-slate"}`}>
                  {sk.includes(s.id) ? "✓ " : "+ "}{s.label}{s.share != null ? <span className="opacity-60"> · {Math.round(s.share * 100)} %</span> : null}
                </button>
              ))}
            </div>
          </div>
        )}
        {tasks.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {tasks.map((t) => (
              <button key={t.id} type="button" aria-pressed={tk.includes(t.id)} onClick={() => setTk(toggle(tk, t.id))}
                className={`badge ${tk.includes(t.id) ? "badge-blue" : "badge-slate"}`}>{tk.includes(t.id) ? "✓ " : "+ "}Tâche {t.label}</button>
            ))}
          </div>
        )}
        {(sk.length > 0 || tk.length > 0) && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-600">Niveau de preuve du projet</p>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Niveau de preuve">
              {TIERS.map((t) => (
                <button key={t.v} type="button" role="radio" aria-checked={tier === t.v} title={t.hint} onClick={() => setTier(t.v)} className={chip(tier === t.v)}>{t.l}</button>
              ))}
            </div>
            <p className="text-xs text-slate-500">{TIERS[tier - 1].hint}</p>
          </div>
        )}
        <div className="space-y-2">
          <p className="text-xs font-medium text-slate-600">Certifications</p>
          <SearchableSelect key={certs.length} name="market_cert" options={certOptions.filter((o) => !certs.includes(o.value))} placeholder="Ajouter une certification (ex. AZ-900, AWS)"
            onChange={(v) => { if (v && !certs.includes(v)) setCerts([...certs, v].slice(0, 10)); }} />
          <div className="flex flex-wrap gap-1">
            {certs.map((c) => (
              <button key={c} type="button" className="badge badge-blue" onClick={() => setCerts(certs.filter((x) => x !== c))} aria-label={`Retirer ${certName.get(c) ?? c}`}>{certName.get(c) ?? c} ×</button>
            ))}
          </div>
        </div>
      </div>

      <div className="space-y-4 rounded-lg bg-slate-50 p-4" aria-live="polite">
        {pending && <p className="muted">Calcul sur toutes les offres...</p>}
        {!pending && !result && <p className="muted">Choisis un scénario : le gain s&apos;affiche immédiatement sur chaque offre ouverte.</p>}
        {!pending && result && "error" in result && <p className="text-sm text-red-700">{result.error}</p>}
        {!pending && ok && (
          <>
            <div className="grid gap-4 sm:grid-cols-4">
              <div><p className="eyebrow">Gain moyen</p><p className={`text-3xl font-semibold tabular-nums ${ok.avgGain > 0 ? "text-emerald-700" : ""}`} data-testid="market-avg">{signed(ok.avgGain)} pts</p><p className="text-xs text-slate-500">{fmt(ok.avgBefore)} → {fmt(ok.avgAfter)} /100</p></div>
              <div><p className="eyebrow">Gain maximal</p><p className="text-2xl font-semibold tabular-nums" data-testid="market-max">+{fmt(ok.maxGain)} pts</p>{ok.best && <p className="truncate text-xs text-slate-500">{ok.best.title}</p>}</div>
              <div><p className="eyebrow">Offres gagnantes</p><p className="text-2xl font-semibold tabular-nums" data-testid="market-improved">{ok.offersImproved}<span className="text-sm font-normal text-slate-500"> / {ok.totalOffers}</span></p></div>
              <div><p className="eyebrow flex items-center gap-1">Paliers franchis <InfoPopover align="right" title="Paliers">À renforcer (&lt; 40), Compétitif (40 à 69), Très compétitif (70 et plus).</InfoPopover></p><p className="text-2xl font-semibold tabular-nums" data-testid="market-tierups">{ok.tierUps}</p></div>
            </div>
            {!ok.totalOffers ? <p className="muted">Aucune offre ouverte à simuler pour le moment.</p> : (
              <>
                <ul className="space-y-2">{visible.map((o) => <OfferRow key={o.id} o={o} focus={o.id === focusOfferId} />)}</ul>
                {ordered.length > visible.length && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowAll(true)}>Voir les {ordered.length} offres</button>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
