"use client";

import { useEffect, useState } from "react";
import { inputCls } from "@/components/FormBits";
import { filterOptions } from "@/lib/search";

type Skill = { skill_id: string; label: string };

/** Choix multiple d'outils dans la table skills (nom ou alias). Envoie des skill_id, jamais du texte libre. */
export const SKILLPICKER_SET_EVENT = "pfe-skillpicker:set";
/** Ajout / retrait ciblé (assistant RH) sans connaître la sélection courante. */
export const SKILLPICKER_PATCH_EVENT = "pfe-skillpicker:patch";
export function patchSkills(persistKey: string, patch: { add?: Skill[]; remove?: string[] }) {
  window.dispatchEvent(new CustomEvent(SKILLPICKER_PATCH_EVENT, { detail: { persistKey, ...patch } }));
}

/** Remplit un SkillPicker (brouillon persistant) depuis un autre composant. */
export function dispatchSkills(persistKey: string, skills: Skill[]) {
  localStorage.setItem(persistKey, JSON.stringify(skills));
  window.dispatchEvent(new CustomEvent(SKILLPICKER_SET_EVENT, { detail: { persistKey, skills } }));
}

export function SkillPicker({ name, initial, search, placeholder = "Ajouter un outil (ex. Python, Docker)", persistKey, options }: {
  name: string; initial: Skill[]; search: (q: string) => Promise<Skill[]>; placeholder?: string;
  /** Clé de brouillon (localStorage) : la sélection survit à un rafraîchissement ou à une erreur. */
  persistKey?: string;
  /** Référentiel complet (phase 10) : filtrage local instantané, sans accents, liste affichée au clic. */
  options?: Skill[];
}) {
  const [selected, setSelectedState] = useState<Skill[]>(initial);
  const setSelected = (v: Skill[]) => {
    setSelectedState(v);
    if (persistKey) localStorage.setItem(persistKey, JSON.stringify(v));
  };
  useEffect(() => {
    if (!persistKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(persistKey) ?? "null");
      if (Array.isArray(saved)) setSelectedState(saved);
    } catch { /* brouillon illisible : ignoré */ }
    const onSet = (e: Event) => {
      const d = (e as CustomEvent<{ persistKey: string; skills: Skill[] }>).detail;
      if (d?.persistKey === persistKey) setSelectedState(d.skills);
    };
    const onPatch = (e: Event) => {
      const d = (e as CustomEvent<{ persistKey: string; add?: Skill[]; remove?: string[] }>).detail;
      if (d?.persistKey !== persistKey) return;
      setSelectedState((cur) => {
        const drop = new Set([...(d.remove ?? []), ...(d.add ?? []).map((s) => s.skill_id)]);
        const next = [...cur.filter((s) => !drop.has(s.skill_id)), ...(d.add ?? [])];
        localStorage.setItem(persistKey, JSON.stringify(next));
        return next;
      });
    };
    window.addEventListener(SKILLPICKER_SET_EVENT, onSet);
    window.addEventListener(SKILLPICKER_PATCH_EVENT, onPatch);
    return () => { window.removeEventListener(SKILLPICKER_SET_EVENT, onSet); window.removeEventListener(SKILLPICKER_PATCH_EVENT, onPatch); };
  }, [persistKey]);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Skill[]>([]);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (options) {
      const chosen = new Set(selected.map((s) => s.skill_id));
      setResults(focused ? filterOptions(options.filter((o) => !chosen.has(o.skill_id)).map((o) => ({ value: o.skill_id, label: o.label })), q, 40).map((o) => ({ skill_id: o.value, label: o.label })) : []);
      return;
    }
    if (!q.trim()) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      const r = await search(q);
      if (!cancelled) setResults(r);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [q, search, options, focused, selected]);

  const add = (s: Skill) => {
    if (!selected.some((x) => x.skill_id === s.skill_id)) setSelected([...selected, s]);
    setQ("");
    setResults([]);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        {selected.map((s) => (
          <span key={s.skill_id} className="flex items-center gap-1 badge badge-slate text-xs">
            {s.label}
            <button
              type="button"
              aria-label={`Retirer ${s.label}`}
              onClick={() => setSelected(selected.filter((x) => x.skill_id !== s.skill_id))}
            >
              ×
            </button>
            <input type="hidden" name={name} value={s.skill_id} />
          </span>
        ))}
      </div>
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 150)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (results[0]) add(results[0]); } }}
        placeholder={placeholder}
        className={inputCls}
        aria-label="Rechercher un outil"
      />
      {results.length > 0 && (
        <ul className="mt-1 max-h-60 overflow-auto rounded-lg border border-slate-200 bg-white text-sm shadow-lg">
          {results.map((r) => (
            <li key={r.skill_id}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(r)} className="w-full px-3 py-1 text-left hover:bg-slate-100">
                {r.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
