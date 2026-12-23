/** Fonctions pures de normalisation partagées par les imports (testées dans tests/import.test.ts). */

/** Minuscules, sans accents, espaces compactés : sert de clé de dédoublonnage. */
export function normalizeKey(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function slugify(value: string): string {
  return normalizeKey(value)
    .replace(/\+/g, "plus")
    .replace(/#/g, "sharp")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** 'http://data.europa.eu/esco/skill/abc-123' -> 'esco:abc-123' */
export function escoSkillId(uri: string): string {
  const last = uri.trim().replace(/\/+$/, "").split("/").pop();
  if (!last) throw new Error(`URI ESCO invalide : ${uri}`);
  return `esco:${last}`;
}

/** Sépare une liste « a | b | c », supprime vides et doublons exacts. */
export function splitList(value: string | null | undefined, sep = "|"): string[] {
  if (!value) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of value.split(sep)) {
    const v = part.trim();
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

/** Chaîne vide -> null. */
export function emptyToNull(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  return v === "" ? null : v;
}

export function toIntOrNull(value: string | null | undefined): number | null {
  const v = (value ?? "").replace(/\s/g, "");
  if (!/^-?\d+$/.test(v)) return null;
  return Number.parseInt(v, 10);
}
