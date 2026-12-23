"use client";

import { useState } from "react";
import { saveOfferStep5 } from "@/app/company/actions";
import { DraftForm } from "@/components/DraftForm";
import { normalizeWeights, weightsTotal, type Weights as W } from "@/lib/scoring/weights";

const LABELS: Record<keyof W, string> = { projects: "Projets", certifications: "Certifications", experiences: "Expériences" };
const COLORS: Record<keyof W, string> = { projects: "bg-blue-600", certifications: "bg-emerald-600", experiences: "bg-amber-500" };
const KEYS = Object.keys(LABELS) as (keyof W)[];

/**
 * Pourcentage par catégorie, total en temps réel. Règle : le total doit faire exactement 100 % et une catégorie
 * sans critère reste à 0 (bouton désactivé sinon). « Ajuster à 100 % » répartit proportionnellement.
 * L'enregistrement recalcule les scores et le classement de toutes les candidatures.
 */
export function WeightsForm({ offerId, initial, has, errorField, errorMessage }: {
  offerId: string; initial: W; has: Record<keyof W, boolean>; errorField?: string | null; errorMessage?: string | null;
}) {
  const [w, setW] = useState<W>(initial);
  const total = weightsTotal(w);
  const invalidEmpty = KEYS.filter((k) => !has[k] && w[k] > 0);
  const ok = total === 100 && invalidEmpty.length === 0;
  const set = (k: keyof W, v: number) => setW({ ...w, [k]: Math.max(0, Math.min(100, Math.round(Number.isFinite(v) ? v : 0))) });

  return (
    <DraftForm draftKey={`offer:${offerId}:5`} action={saveOfferStep5} errorField={errorField} errorMessage={errorMessage} className="space-y-5 card">
      <input type="hidden" name="offer_id" value={offerId} />
      <p className="muted">Indiquez l&apos;importance de chaque catégorie dans le score (en %). Le total doit faire 100 %.</p>
      {KEYS.map((k) => (
        <div key={k} className="grid items-center gap-2 sm:grid-cols-[9rem_1fr_7rem]">
          <label htmlFor={`w_${k}`} className="text-sm font-medium">{LABELS[k]}</label>
          <input type="range" min={0} max={100} step={1} value={w[k]} disabled={!has[k]} aria-label={`${LABELS[k]} (curseur)`}
            onChange={(e) => set(k, Number(e.target.value))} className="w-full accent-slate-900" />
          <span className="flex items-center gap-1">
            <input id={`w_${k}`} type="number" min={0} max={100} name={`w_${k}`} value={w[k]}
              onChange={(e) => set(k, Number(e.target.value))} className="input w-20 py-1.5" />
            <span className="text-sm text-slate-500">%</span>
          </span>
          {!has[k] && <span className="text-xs text-amber-800 sm:col-start-2">Aucun critère dans cette catégorie : poids 0 obligatoire.</span>}
        </div>
      ))}
      <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
        {KEYS.map((k) => <div key={k} className={COLORS[k]} style={{ width: `${Math.min(100, w[k])}%` }} />)}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className={`text-sm font-medium ${ok ? "text-emerald-700" : "text-red-700"}`} data-testid="weights-total" aria-live="polite">
          Total : {total} %{total !== 100 ? ` (${total > 100 ? `${total - 100} % en trop` : `il manque ${100 - total} %`})` : ""}
          {invalidEmpty.length > 0 && " · une catégorie sans critère doit rester à 0"}
        </p>
        <div className="flex gap-2">
          <button type="button" className="btn btn-secondary btn-sm" disabled={ok} onClick={() => setW(normalizeWeights(w, has))}>Ajuster à 100 %</button>
          <button disabled={!ok} className="btn btn-primary">Valider les pondérations</button>
        </div>
      </div>
      <p className="text-xs text-slate-500">L&apos;enregistrement recalcule immédiatement les scores et le classement des candidats de l&apos;offre.</p>
    </DraftForm>
  );
}
