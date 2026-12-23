"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { filterOptions, type Option } from "@/lib/search";
import { firstValue, usePersistentField } from "@/components/usePersistentField";

/**
 * Sélection avec recherche : au clic ou à la saisie, affiche les options et filtre en temps réel
 * (insensible à la casse et aux accents). La valeur part dans un champ caché `name`, persisté en brouillon.
 */
export function SearchableSelect({
  name, options, defaultValue = "", placeholder = "Rechercher...", draftKey, allowFree = false, onChange, id, ariaLabel, invalid,
}: {
  name: string; options: Option[]; defaultValue?: string; placeholder?: string;
  /** Clé du brouillon du formulaire parent (DraftForm) : la sélection survit aux erreurs et rechargements. */
  draftKey?: string;
  /** Accepte une saisie libre (ex. entreprise absente de la liste). */
  allowFree?: boolean;
  onChange?: (value: string, option: Option | null) => void;
  id?: string; ariaLabel?: string; invalid?: boolean;
}) {
  const [value, setValue] = usePersistentField(draftKey, name, defaultValue, firstValue);
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const cb = useRef(onChange);
  cb.current = onChange;

  const byValue = useMemo(() => new Map(options.map((o) => [o.value, o])), [options]);
  const selected = byValue.get(value) ?? null;
  const shown = useMemo(() => filterOptions(options, query ?? "", 60), [options, query]);
  // Informe le parent de toute valeur, y compris restaurée d'un brouillon.
  useEffect(() => cb.current?.(value, byValue.get(value) ?? null), [value, byValue]);

  const choose = (o: Option) => {
    setValue(o.value);
    setQuery(null);
    setOpen(false);
  };
  const display = query ?? (selected?.label ?? (allowFree ? value : ""));

  return (
    <div className="relative">
      <input type="hidden" name={name} value={value} />
      <div className="relative">
        <input
          id={id} type="text" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
          aria-label={ariaLabel} aria-invalid={invalid || undefined} autoComplete="off" placeholder={placeholder}
          className={`input pr-8 ${invalid ? "!border-red-500" : ""}`} value={display}
          onFocus={() => { setOpen(true); setActive(0); }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setActive(0);
            if (allowFree) setValue(e.target.value);
          }}
          onBlur={() => setTimeout(() => { setOpen(false); setQuery(null); }, 120)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(shown.length - 1, a + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
            else if (e.key === "Enter") {
              e.preventDefault();
              if (open && shown[active]) choose(shown[active]);
              else { setOpen(false); setQuery(null); }
            } else if (e.key === "Escape") { setOpen(false); setQuery(null); }
          }}
        />
        {value && (
          <button type="button" aria-label="Effacer la sélection" className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
            onMouseDown={(e) => e.preventDefault()} onClick={() => { setValue(""); setQuery(null); }}>
            ×
          </button>
        )}
      </div>
      {open && (
        <ul id={listId} role="listbox" className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-lg">
          {shown.map((o, i) => (
            <li key={o.value} role="option" aria-selected={o.value === value}
              className={`cursor-pointer px-3 py-1.5 ${i === active ? "bg-slate-100" : ""} ${o.value === value ? "font-medium text-brand-700" : ""}`}
              onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => choose(o)}>
              {o.label}
              {o.hint && <span className="ml-1 text-xs text-slate-500">· {o.hint}</span>}
            </li>
          ))}
          {!shown.length && <li className="px-3 py-1.5 text-slate-500">{allowFree ? "Aucune correspondance : la saisie libre sera utilisée." : "Aucun résultat."}</li>}
        </ul>
      )}
    </div>
  );
}
