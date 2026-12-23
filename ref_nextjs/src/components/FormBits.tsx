"use client";

import { useFormStatus } from "react-dom";
import type { ActionState } from "@/app/student/profile/actions";

export const inputCls = "input";

export function Field({
  label, name, error, hint, incomplete, children,
}: {
  label: string; name?: string; error?: string; hint?: string;
  /** Indicateur discret « incomplet » (import de CV) : n'empêche ni l'édition ni l'enregistrement. */
  incomplete?: boolean; children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={name} className="label">
        {label}
      </label>
      {children}
      {incomplete && !error && <p className="text-[11px] font-medium text-amber-700" data-testid="incomplete">incomplet</p>}
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
      {error && (
        <p className="text-xs text-red-700" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function SubmitButton({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button disabled={pending} className="btn btn-primary">
      {pending ? "Enregistrement..." : children}
    </button>
  );
}

export function StateMessage({ state }: { state: ActionState }) {
  if (!state?.message && !state?.fieldErrors?.form) return null;
  return (
    <p role="status" className={`text-sm font-medium ${state.ok ? "text-emerald-700" : "text-red-700"}`}>
      {state.message ?? state.fieldErrors?.form}
    </p>
  );
}

export function CheckboxGroup({
  name, options, selected,
}: { name: string; options: { id: string; label: string }[]; selected: string[] }) {
  return (
    <div className="grid gap-1 sm:grid-cols-2">
      {options.map((o) => (
        <label key={o.id} className="flex items-center gap-2 rounded-md px-1 py-0.5 text-sm text-slate-700 hover:bg-slate-50">
          <input type="checkbox" name={name} value={o.id} defaultChecked={selected.includes(o.id)} />
          {o.label}
        </label>
      ))}
    </div>
  );
}
