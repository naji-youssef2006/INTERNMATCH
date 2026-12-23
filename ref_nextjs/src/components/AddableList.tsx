"use client";

import { useMemo, useState } from "react";
import { addItem, filterOptions, removeItem, resolveTyped, type Option } from "@/lib/search";
import { listValue, usePersistentField } from "@/components/usePersistentField";

/**
 * Liste ajoutable un par un (missions, tâches) : champ avec suggestions + bouton « Ajouter » ou Entrée,
 * puces supprimables, champs cachés `name` (un par élément) synchronisés avec le formulaire et le brouillon.
 * Seules les valeurs du référentiel sont acceptées (compatibilité avec la validation serveur).
 */
export function AddableList({ name, options, initial = [], draftKey, placeholder = "Ajouter une mission..." }: {
  name: string; options: Option[]; initial?: string[]; draftKey?: string; placeholder?: string;
}) {
  const [items, setItems] = usePersistentField<string[]>(draftKey, name, initial, listValue);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const allowed = useMemo(() => new Set(options.map((o) => o.value)), [options]);
  const label = useMemo(() => new Map(options.map((o) => [o.value, o.label])), [options]);
  const available = useMemo(() => options.filter((o) => !items.includes(o.value)), [options, items]);
  const shown = useMemo(() => filterOptions(available, q, 30), [available, q]);

  const add = (o: Option | null) => {
    if (!o) return;
    setItems(addItem(items, o.value, allowed));
    setQ("");
    setActive(0);
  };

  return (
    <div className="space-y-2">
      <ul className="flex flex-wrap gap-1.5" aria-label="Éléments ajoutés">
        {items.map((v) => (
          <li key={v} className="badge badge-blue gap-1.5 py-1">
            {label.get(v) ?? v}
            <button type="button" aria-label={`Retirer ${label.get(v) ?? v}`} className="text-brand-700/70 hover:text-brand-700" onClick={() => setItems(removeItem(items, v))}>×</button>
            <input type="hidden" name={name} value={v} />
          </li>
        ))}
        {!items.length && <li className="text-xs text-slate-500">Aucun élément pour l&apos;instant.</li>}
      </ul>
      <div className="relative flex gap-2">
        <input
          type="text" className="input" value={q} placeholder={placeholder} autoComplete="off" role="combobox" aria-expanded={open}
          onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)}
          onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); add(open && shown[active] ? shown[active] : resolveTyped(available, q)); }
            else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(shown.length - 1, a + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
            else if (e.key === "Escape") setOpen(false);
          }}
        />
        <button type="button" className="btn btn-secondary" disabled={!available.length} onClick={() => add(shown[active] ?? resolveTyped(available, q))}>+ Ajouter</button>
        {open && shown.length > 0 && (
          <ul role="listbox" className="absolute left-0 top-full z-20 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-lg">
            {shown.map((o, i) => (
              <li key={o.value} role="option" aria-selected={i === active} className={`cursor-pointer px-3 py-1.5 ${i === active ? "bg-slate-100" : ""}`}
                onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => add(o)}>
                {o.label}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
