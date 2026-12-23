"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { extractOfferDraftAction } from "@/app/company/actions";
import { dispatchDraft } from "@/components/DraftForm";
import { dispatchSkills } from "@/components/SkillPicker";
import { VoiceInput } from "@/components/VoiceInput";
import { DRAFT_PREFIX } from "@/lib/draft";
import { appendDictation } from "@/lib/voice";
import { CATEGORY_LABELS } from "@/lib/certifications/labels";
import type { OfferDraft } from "@/lib/prefill/offer";

/** Critères suggérés conservés pour les étapes 2 à 5 (appliqués par SmartFillApplier). */
export const SMARTFILL_STORE = "pfe-smartfill:offer";
const MODE = { standard: "Standard", balanced: "Polyvalent / Équilibré", specialist: "Spécialiste" } as const;
const MIN_CHARS = 40;
const AUTO_DELAY_MS = 1200;

/**
 * Remplit le formulaire de l'étape 1 (offre `offerId`, ou nouvelle offre) et mémorise les critères suggérés.
 * Utilisé par le panneau « Remplissage intelligent » et par l'assistant. Rien n'est enregistré en base.
 */
export function applyOfferDraft(offerId: string | null, d: OfferDraft) {
  dispatchDraft(`offer:${offerId ?? "new"}:1`, Object.fromEntries(Object.entries({
    title: d.title, description: d.description, city: d.city, duration_months: d.duration_months?.toString(),
    positions: d.positions?.toString(), domain_category_id: d.domain_category_id, profile_mode: d.profile_mode,
  }).filter(([, v]) => v != null) as [string, string][]));
  localStorage.setItem(SMARTFILL_STORE, JSON.stringify(d));
}

/**
 * Panneau « Remplissage intelligent » : fiche collée, écrite ou dictée -> champs de l'offre remplis automatiquement
 * (analyse lancée seule après une pause de saisie ou à l'arrêt de la dictée). Le RH relit et enregistre.
 */
export function OfferSmartFill({ offerId }: { offerId: string | null }) {
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<OfferDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const analyzed = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const analyze = (value = text) => {
    const v = value.trim();
    if (v.length < MIN_CHARS || v === analyzed.current) return;
    analyzed.current = v;
    start(async () => {
      const r = await extractOfferDraftAction(v);
      if (!r.ok) return setError(r.error);
      setError(null);
      setDraft(r.draft);
      applyOfferDraft(offerId, r.draft);
    });
  };
  const schedule = (value: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => analyze(value), AUTO_DELAY_MS);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return (
    <section className="card space-y-3 border-brand-100 bg-brand-50/40">
      <div>
        <h2 className="section-title">Remplissage intelligent</h2>
        <p className="muted">Écrivez, collez ou dictez votre fiche de poste : les champs ci-dessous se remplissent automatiquement. Vous relisez avant d&apos;enregistrer.</p>
      </div>
      <textarea className="input" rows={5} value={text} aria-label="Fiche de poste"
        onChange={(e) => { setText(e.target.value); schedule(e.target.value); }}
        placeholder="Ex. : Nous recrutons un Data Engineer junior en PFE à Casablanca pour 6 mois. Compétences : Python, SQL. Un plus : Docker." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <VoiceInput label="Dicter la fiche" onText={(t) => setText((v) => { const next = appendDictation(v, t); schedule(next); return next; })} />
        <button type="button" className="btn btn-brand btn-sm" disabled={pending || text.trim().length < MIN_CHARS} onClick={() => { analyzed.current = ""; analyze(); }}>
          {pending ? "Analyse..." : "Pré-remplir maintenant"}
        </button>
      </div>
      {text.trim().length > 0 && text.trim().length < MIN_CHARS && <p className="text-xs text-slate-500">Encore quelques mots ({MIN_CHARS} caractères minimum).</p>}
      {error && <p role="alert" className="alert alert-error">{error}</p>}
      {draft && (
        <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs" data-testid="smartfill-summary" aria-live="polite">
          <p className="mb-1 font-medium text-slate-900">✓ Formulaire rempli automatiquement :</p>
          <ul className="grid gap-1 sm:grid-cols-2">
            <li>Titre : {draft.title ?? "—"}</li>
            <li>Ville : {draft.city ?? "—"} · {draft.duration_months ?? "?"} mois · {draft.positions ?? 1} poste(s)</li>
            <li>Domaine : {draft.domain_category_id ? CATEGORY_LABELS[draft.domain_category_id] : "—"}</li>
            <li>Stratégie : {MODE[draft.profile_mode]}</li>
            <li>Outils indispensables : {draft.required_tools.map((t) => t.label).join(", ") || "—"}</li>
            <li>Outils souhaitables : {draft.desired_tools.map((t) => t.label).join(", ") || "—"}</li>
            <li>Pondérations suggérées : {draft.weights.projects} / {draft.weights.certifications} / {draft.weights.experiences}</li>
          </ul>
          <p className="mt-1 text-slate-500">Les critères suggérés vous seront proposés aux étapes 2 à 5.</p>
        </div>
      )}
    </section>
  );
}

/** Propose d'appliquer les critères suggérés à l'étape courante (2 à 5). */
export function SmartFillApplier({ offerId, step }: { offerId: string; step: number }) {
  const [draft, setDraft] = useState<OfferDraft | null>(null);
  useEffect(() => {
    try { setDraft(JSON.parse(localStorage.getItem(SMARTFILL_STORE) ?? "null")); } catch { setDraft(null); }
  }, []);
  if (!draft) return null;
  const apply = () => {
    const key = `offer:${offerId}:${step}`;
    if (step === 2) dispatchDraft(key, { categories: draft.cert_categories });
    if (step === 3) dispatchDraft(key, { use_duration: ["on"], missions: draft.tasks });
    if (step === 4) {
      dispatchSkills(`${DRAFT_PREFIX}${key}:required_tools`, draft.required_tools);
      dispatchSkills(`${DRAFT_PREFIX}${key}:desired_tools`, draft.desired_tools);
      dispatchDraft(key, { tasks: draft.tasks, signals: ["public_link", "active_repo"] });
    }
    if (step === 5) {
      dispatchDraft(key, { w_projects: String(draft.weights.projects), w_certifications: String(draft.weights.certifications), w_experiences: String(draft.weights.experiences) });
      localStorage.removeItem(SMARTFILL_STORE);
    }
  };
  return (
    <div className="alert alert-warning flex flex-wrap items-center justify-between gap-2" role="status">
      <span>Suggestions du remplissage intelligent disponibles pour cette étape.</span>
      <span className="flex gap-2">
        <button type="button" className="btn btn-secondary btn-sm" onClick={apply}>Appliquer les suggestions</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { localStorage.removeItem(SMARTFILL_STORE); setDraft(null); }}>Ignorer</button>
      </span>
    </div>
  );
}
