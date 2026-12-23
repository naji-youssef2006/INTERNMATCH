"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DRAFT_PREFIX, draftToRestore, parseDraft, planApply, serializeEntries, type DraftValues, type FieldEntry } from "@/lib/draft";

type El = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function fields(form: HTMLFormElement): El[] {
  return [...form.elements].filter((el): el is El => "name" in el && Boolean((el as El).name));
}
const toEntry = (el: El): FieldEntry => ({ name: el.name, type: (el as HTMLInputElement).type || el.tagName.toLowerCase(), value: el.value, checked: (el as HTMLInputElement).checked });

/** Écrit une valeur en passant par React (déclenche onChange des champs contrôlés). */
function setNativeValue(el: El, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

export function applyDraftToForm(form: HTMLFormElement, values: DraftValues) {
  const els = fields(form);
  for (const step of planApply(els.map(toEntry), values)) {
    const el = els[step.index];
    if (step.kind === "toggle") (el as HTMLInputElement).click();
    else setNativeValue(el, step.value ?? "");
  }
}

/** Événement pour remplir un formulaire depuis un autre composant (remplissage intelligent, CV). */
export const DRAFT_APPLY_EVENT = "pfe-draft:apply";
export function dispatchDraft(draftKey: string, values: DraftValues) {
  localStorage.setItem(DRAFT_PREFIX + draftKey, JSON.stringify(values));
  window.dispatchEvent(new CustomEvent(DRAFT_APPLY_EVENT, { detail: { draftKey, values } }));
}

/**
 * Formulaire avec sauvegarde continue (localStorage) et conservation des saisies après erreur :
 * aucune valeur n'est perdue en cas d'échec de validation, d'erreur serveur ou de rafraîchissement.
 */
export function DraftForm({ draftKey, action, state, errorField, errorMessage, className, children }: {
  draftKey: string;
  action: (fd: FormData) => void | Promise<void>;
  /** Résultat d'une action useActionState (formulaires étudiants). */
  state?: { ok: boolean; fieldErrors?: Record<string, string> } | null;
  /** Erreur transmise par redirection (assistant RH). */
  errorField?: string | null;
  errorMessage?: string | null;
  className?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [notice, setNotice] = useState(false);
  const key = DRAFT_PREFIX + draftKey;

  const snapshot = useCallback(() => (ref.current ? serializeEntries(fields(ref.current).map(toEntry)) : {}), []);
  const clear = useCallback(() => {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
    for (const k of Object.keys(localStorage)) if (k.startsWith(`${key}:`)) localStorage.removeItem(k);
  }, [key]);

  // Restauration au chargement.
  useEffect(() => {
    const form = ref.current;
    if (!form) return;
    const d = draftToRestore({ hasError: Boolean(errorMessage), pending: parseDraft(sessionStorage.getItem(key)), local: parseDraft(localStorage.getItem(key)) });
    if (d.clear) clear();
    if (d.values) applyDraftToForm(form, d.values);
    setNotice(d.notice);
    if (errorMessage) sessionStorage.removeItem(key);
  }, [key, errorMessage, clear]);

  // Réponse d'une action : succès => brouillon effacé ; erreur => valeurs soumises rétablies.
  useEffect(() => {
    if (!state || !ref.current) return;
    if (state.ok) {
      clear();
      setNotice(false);
    } else {
      const pending = parseDraft(sessionStorage.getItem(key));
      const form = ref.current;
      if (pending) requestAnimationFrame(() => applyDraftToForm(form, pending));
    }
  }, [state, key, clear]);

  // Champ en erreur signalé précisément (erreur transmise par redirection).
  useEffect(() => {
    const form = ref.current;
    if (!form || !errorField || !errorMessage) return;
    const el = form.querySelector<HTMLElement>(`[name="${CSS.escape(errorField)}"]`);
    if (!el) return;
    el.setAttribute("aria-invalid", "true");
    el.classList.add("!border-red-500", "ring-2", "ring-red-500/20");
    if (!el.parentElement?.querySelector("[data-draft-error]")) {
      const p = document.createElement("p");
      p.dataset.draftError = "1";
      p.setAttribute("role", "alert");
      p.className = "mt-1 text-xs text-red-700";
      p.textContent = errorMessage;
      el.insertAdjacentElement("afterend", p);
    }
    el.focus();
  }, [errorField, errorMessage]);

  // Remplissage depuis un autre composant.
  useEffect(() => {
    const onApply = (e: Event) => {
      const d = (e as CustomEvent<{ draftKey: string; values: DraftValues }>).detail;
      if (d?.draftKey === draftKey && ref.current) applyDraftToForm(ref.current, d.values);
    };
    window.addEventListener(DRAFT_APPLY_EVENT, onApply);
    return () => window.removeEventListener(DRAFT_APPLY_EVENT, onApply);
  }, [draftKey]);

  const save = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => localStorage.setItem(key, JSON.stringify(snapshot())), 300);
  };

  return (
    <form ref={ref} action={action} className={className} onInput={save} onChange={save}
      onSubmit={() => sessionStorage.setItem(key, JSON.stringify(snapshot()))}>
      {notice && (
        <p className="alert alert-warning flex flex-wrap items-center justify-between gap-2" role="status">
          Brouillon non enregistré restauré.
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { clear(); setNotice(false); ref.current?.reset(); }}>Effacer le brouillon</button>
        </p>
      )}
      {children}
    </form>
  );
}
