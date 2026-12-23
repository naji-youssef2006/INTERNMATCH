import { normalizeKey } from "@/lib/import/normalize";

/**
 * Types d'établissements visibles à l'inscription (section 13.2) : types par défaut,
 * plus bts_public / cpge_* quand le niveau d'études correspond.
 */
export function visibleTypes(defaults: string[], studyLevel: string): (type: string) => boolean {
  const level = normalizeKey(studyLevel);
  return (type) =>
    defaults.includes(type) ||
    (type === "bts_public" && level.includes("bts")) ||
    (type.startsWith("cpge_") && level.includes("cpge"));
}

const IT_ORDER: Record<string, number> = { core: 0, related: 1 };

/** Tri : pertinence_it = core d'abord, puis related, puis le reste ; ensuite par nom. */
export function compareInstitutions(
  a: { nom: string; pertinence_it: string | null },
  b: { nom: string; pertinence_it: string | null },
): number {
  return (IT_ORDER[a.pertinence_it ?? ""] ?? 2) - (IT_ORDER[b.pertinence_it ?? ""] ?? 2) || a.nom.localeCompare(b.nom, "fr");
}
