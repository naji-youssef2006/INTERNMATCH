"use client";

import { useEffect, useRef, useState } from "react";

export type FormStep = {
  title: string;
  /** Noms des champs de l'étape : en cas d'erreur serveur, on revient à la première étape fautive. */
  fields?: string[];
  optional?: boolean;
  content: React.ReactNode;
};

/**
 * Formulaire guidé étape par étape, à placer DANS un <form>. Toutes les étapes restent montées
 * (les valeurs sont soumises et le brouillon conservé) ; seule l'étape courante est visible.
 * « Suivant » valide les champs de l'étape avant d'avancer ; le bouton d'envoi n'apparaît qu'à la dernière étape.
 */
export function FormSteps({ steps, errors, submit }: {
  steps: FormStep[];
  errors?: Record<string, string> | null;
  submit: React.ReactNode;
}) {
  const [i, setI] = useState(0);
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const last = i === steps.length - 1;

  useEffect(() => {
    if (!errors) return;
    const keys = Object.keys(errors);
    const idx = steps.findIndex((s) => s.fields?.some((f) => keys.includes(f)));
    if (idx >= 0) setI(idx);
  }, [errors, steps]);

  const next = () => {
    const box = refs.current[i];
    const invalid = box ? [...box.querySelectorAll<HTMLInputElement>("input, select, textarea")].find((el) => !el.disabled && !el.checkValidity()) : null;
    if (invalid) { invalid.reportValidity(); return; }
    setI((v) => Math.min(v + 1, steps.length - 1));
  };

  return (
    <div className="space-y-4">
      <ol className="flex flex-wrap gap-1.5" aria-label="Étapes du formulaire">
        {steps.map((s, k) => (
          <li key={s.title}>
            <button type="button" onClick={() => (k < i ? setI(k) : k > i ? next() : undefined)} aria-current={k === i ? "step" : undefined}
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${k === i ? "bg-slate-900 text-white" : k < i ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
              <span>{k < i ? "✓" : k + 1}</span>{s.title}{s.optional ? <span className="opacity-60">(facultatif)</span> : null}
            </button>
          </li>
        ))}
      </ol>
      {steps.map((s, k) => (
        <div key={s.title} ref={(el) => { refs.current[k] = el; }} hidden={k !== i} className="space-y-3">
          {s.content}
        </div>
      ))}
      <div className="sticky bottom-0 -mx-5 flex items-center justify-between gap-2 border-t border-slate-100 bg-white px-5 pt-3">
        {i > 0 ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setI(i - 1)}>← Retour</button> : <span />}
        {last ? submit : <button type="button" className="btn btn-primary btn-sm" onClick={next}>Suivant →</button>}
      </div>
    </div>
  );
}

/** Choix rapide en puces (boutons radio stylés). */
export function ChipRadio({ name, options, defaultValue, allowNone = true }: {
  name: string; options: { value: string; label: string }[]; defaultValue?: string | null; allowNone?: boolean;
}) {
  const [v, setV] = useState(defaultValue ?? "");
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup">
      {allowNone && <input type="hidden" name={v ? undefined : name} value="" />}
      {options.map((o) => (
        <label key={o.value} className={`cursor-pointer rounded-full border px-3 py-1 text-sm transition has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500 ${v === o.value ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-brand-500"}`}>
          <input type="radio" name={name} value={o.value} checked={v === o.value} className="sr-only"
            onChange={() => setV(o.value)} onClick={() => { if (allowNone && v === o.value) setV(""); }} />
          {o.label}
        </label>
      ))}
    </div>
  );
}
