/** Filtrage d'options et listes ajoutables (phase 10). Pur : insensible à la casse et aux accents. */
import { normalizeKey } from "./import/normalize";

export type Option = { value: string; label: string; hint?: string | null; keywords?: string | null };

/** Tous les mots saisis doivent apparaître (libellé, précision, mots-clés) ; les libellés qui commencent par la saisie d'abord. */
export function filterOptions(options: Option[], query: string, limit = 50): Option[] {
  const q = normalizeKey(query);
  if (!q) return options.slice(0, limit);
  const words = q.split(" ");
  const hits: { o: Option; rank: number }[] = [];
  for (const o of options) {
    const label = normalizeKey(o.label);
    const hay = `${label} ${normalizeKey(o.hint)} ${normalizeKey(o.keywords)}`;
    if (words.every((w) => hay.includes(w))) hits.push({ o, rank: label.startsWith(q) ? 0 : label.includes(q) ? 1 : 2 });
  }
  return hits.sort((a, b) => a.rank - b.rank).slice(0, limit).map((h) => h.o);
}

/** Ajoute une valeur une seule fois ; si une liste autorisée est fournie, rejette les valeurs inconnues. */
export function addItem(list: string[], value: string, allowed?: Set<string>): string[] {
  const v = value.trim();
  if (!v || list.includes(v) || (allowed && !allowed.has(v))) return list;
  return [...list, v];
}

export const removeItem = (list: string[], value: string) => list.filter((x) => x !== value);

/** Option correspondant exactement à une saisie (libellé ou valeur), sinon la première suggestion. */
export function resolveTyped(options: Option[], typed: string): Option | null {
  const q = normalizeKey(typed);
  if (!q) return null;
  return options.find((o) => normalizeKey(o.label) === q || normalizeKey(o.value) === q) ?? filterOptions(options, typed, 1)[0] ?? null;
}
