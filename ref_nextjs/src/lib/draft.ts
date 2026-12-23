/**
 * Brouillons de formulaires (phase 9) : logique pure, testée sans navigateur.
 * Les champs « hidden », « search », « file » et mots de passe ne sont jamais enregistrés.
 */
export type DraftValues = Record<string, string | string[]>;
export type FieldEntry = { name: string; type: string; value: string; checked?: boolean };
export type ApplyStep = { index: number; kind: "value" | "toggle"; value?: string };

export const DRAFT_PREFIX = "pfe-draft:";
const SKIP = new Set(["hidden", "file", "password", "submit", "button", "search", "reset"]);

export function serializeEntries(entries: FieldEntry[]): DraftValues {
  const out: DraftValues = {};
  for (const e of entries) {
    if (!e.name || SKIP.has(e.type)) continue;
    if (e.type === "checkbox") {
      const arr = (out[e.name] as string[] | undefined) ?? [];
      if (e.checked) arr.push(e.value);
      out[e.name] = arr;
    } else if (e.type === "radio") {
      if (e.checked) out[e.name] = e.value;
    } else out[e.name] = e.value;
  }
  return out;
}

/** Actions minimales pour ramener le formulaire aux valeurs du brouillon. */
export function planApply(entries: FieldEntry[], values: DraftValues): ApplyStep[] {
  return entries.flatMap((e, index): ApplyStep[] => {
    if (!e.name || SKIP.has(e.type) || !(e.name in values)) return [];
    const v = values[e.name];
    if (e.type === "checkbox") {
      const want = Array.isArray(v) ? v.includes(e.value) : v === e.value;
      return want !== Boolean(e.checked) ? [{ index, kind: "toggle" }] : [];
    }
    if (e.type === "radio") return v === e.value && !e.checked ? [{ index, kind: "toggle" }] : [];
    const s = Array.isArray(v) ? v[0] ?? "" : v;
    return s !== e.value ? [{ index, kind: "value", value: s }] : [];
  });
}

export const isEmptyDraft = (v: DraftValues | null | undefined) =>
  !v || Object.values(v).every((x) => (Array.isArray(x) ? x.length === 0 : x.trim() === ""));

/**
 * Brouillon à restaurer au chargement :
 * - erreur de soumission : valeurs soumises (aucune perte) ;
 * - soumission précédente réussie : on efface ;
 * - sinon brouillon local non soumis (rafraîchissement, onglet fermé).
 */
export function draftToRestore(o: { hasError: boolean; pending: DraftValues | null; local: DraftValues | null }) {
  if (o.hasError) return { values: o.pending ?? o.local, clear: false, notice: false };
  if (o.pending) return { values: null, clear: true, notice: false };
  return { values: isEmptyDraft(o.local) ? null : o.local, clear: false, notice: !isEmptyDraft(o.local) };
}

export function parseDraft(raw: string | null): DraftValues | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as DraftValues) : null;
  } catch {
    return null;
  }
}
