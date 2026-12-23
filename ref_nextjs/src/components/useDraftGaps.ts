"use client";

import { useEffect, useState } from "react";
import { DRAFT_PREFIX } from "@/lib/draft";

/**
 * Champs signalés « incomplet » pour un brouillon de formulaire (import de CV, ajout incrémental).
 * Stockés sous `${DRAFT_PREFIX}${draftKey}:__gaps` : DraftForm efface automatiquement cette sous-clé
 * après un enregistrement réussi. Indicatif seulement : n'empêche ni l'édition ni l'enregistrement.
 */
const EVENT = "pfe-draft:gaps";
const storeKey = (draftKey: string) => `${DRAFT_PREFIX}${draftKey}:__gaps`;

export function setDraftGaps(draftKey: string, fields: string[]) {
  if (fields.length) localStorage.setItem(storeKey(draftKey), JSON.stringify(fields));
  else localStorage.removeItem(storeKey(draftKey));
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { draftKey, fields } }));
}

/** `gap("source_url")` : vrai si le champ a été signalé incomplet pour ce brouillon. */
export function useDraftGaps(draftKey: string): (field: string) => boolean {
  const [gaps, setGaps] = useState<string[]>([]);
  useEffect(() => {
    try { setGaps(JSON.parse(localStorage.getItem(storeKey(draftKey)) ?? "[]")); } catch { setGaps([]); }
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ draftKey: string; fields: string[] }>).detail;
      if (d?.draftKey === draftKey) setGaps(d.fields);
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [draftKey]);
  return (field) => gaps.includes(field);
}
