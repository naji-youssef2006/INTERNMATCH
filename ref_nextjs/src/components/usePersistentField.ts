"use client";

import { useCallback, useEffect, useState } from "react";
import { DRAFT_APPLY_EVENT } from "@/components/DraftForm";
import { DRAFT_PREFIX, parseDraft, type DraftValues } from "@/lib/draft";

/**
 * Valeur d'un champ caché persistée en brouillon (localStorage `${DRAFT_PREFIX}${draftKey}:${name}`).
 * Restaurée au chargement (sous-clé, sinon brouillon du formulaire) et mise à jour par les remplissages automatiques.
 * Effacée avec le brouillon du formulaire (DraftForm supprime les sous-clés après un enregistrement réussi).
 */
export function usePersistentField<T>(
  draftKey: string | undefined, name: string | undefined, initial: T, fromDraft: (v: string | string[]) => T,
): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(initial);
  const subKey = draftKey && name ? `${DRAFT_PREFIX}${draftKey}:${name}` : null;

  useEffect(() => {
    if (!subKey || !draftKey || !name) return;
    try {
      const own = localStorage.getItem(subKey);
      if (own !== null) setValue(JSON.parse(own) as T);
      else {
        const form = parseDraft(localStorage.getItem(DRAFT_PREFIX + draftKey));
        if (form && name in form) setValue(fromDraft(form[name]));
      }
    } catch { /* brouillon illisible : ignoré */ }
    const onApply = (e: Event) => {
      const d = (e as CustomEvent<{ draftKey: string; values: DraftValues }>).detail;
      if (d?.draftKey !== draftKey || !(name in d.values)) return;
      const v = fromDraft(d.values[name]);
      setValue(v);
      localStorage.setItem(subKey, JSON.stringify(v));
    };
    window.addEventListener(DRAFT_APPLY_EVENT, onApply);
    return () => window.removeEventListener(DRAFT_APPLY_EVENT, onApply);
    // fromDraft est une conversion pure : volontairement hors dépendances.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subKey, draftKey, name]);

  const set = useCallback((v: T) => {
    setValue(v);
    if (subKey) localStorage.setItem(subKey, JSON.stringify(v));
  }, [subKey]);
  return [value, set];
}

export const firstValue = (v: string | string[]) => (Array.isArray(v) ? v[0] ?? "" : v);
export const listValue = (v: string | string[]) => (Array.isArray(v) ? v : v ? [v] : []);
