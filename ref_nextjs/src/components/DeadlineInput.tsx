"use client";

import { useEffect, useState } from "react";
import { isoToLocalInput } from "@/lib/offers/time";
import { firstValue, usePersistentField } from "@/components/usePersistentField";

/**
 * Date limite saisie dans le fuseau du navigateur, envoyée en ISO (champ caché `name`) :
 * pas de décalage si le serveur est dans un autre fuseau. Persistée en brouillon.
 */
export function DeadlineInput({ name, defaultIso, draftKey }: { name: string; defaultIso?: string | null; draftKey?: string }) {
  const [iso, setIso] = usePersistentField(draftKey, name, defaultIso ?? "", firstValue);
  const [local, setLocal] = useState("");
  useEffect(() => setLocal(isoToLocalInput(iso)), [iso]);
  return (
    <>
      <input type="hidden" name={name} value={iso} />
      <input type="datetime-local" className="input" value={local} aria-label="Date limite de candidature"
        onChange={(e) => {
          setLocal(e.target.value);
          const d = new Date(e.target.value);
          setIso(e.target.value && Number.isFinite(d.getTime()) ? d.toISOString() : "");
        }} />
    </>
  );
}
