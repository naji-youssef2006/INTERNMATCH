/** Indicateur de complétude (0 à 100 %) et règle « peut postuler » (section 5, fin du profil). Pur. */

export const COMPLETENESS_WEIGHTS = {
  step1: 40,        // informations obligatoires de l'étape 1
  certification: 15,
  project: 25,
  projectLink: 5,   // au moins un projet avec lien
  experience: 15,
} as const;

export type CompletenessInput = {
  full_name?: string | null;
  email?: string | null;
  city?: string | null;
  institution_id?: string | null;
  institution_free_text?: string | null;
  study_level?: string | null;
  projects: { source_url?: string | null }[];
  certificationsCount: number;
  experiencesCount: number;
};

export function isStep1Complete(p: CompletenessInput): boolean {
  return Boolean(
    p.full_name?.trim() && p.email?.trim() && p.city?.trim() &&
      (p.institution_id || p.institution_free_text?.trim()) && p.study_level?.trim(),
  );
}

export function computeCompleteness(p: CompletenessInput): number {
  const w = COMPLETENESS_WEIGHTS;
  let score = 0;
  if (isStep1Complete(p)) score += w.step1;
  if (p.certificationsCount > 0) score += w.certification;
  if (p.projects.length > 0) score += w.project;
  if (p.projects.some((x) => x.source_url)) score += w.projectLink;
  if (p.experiencesCount > 0) score += w.experience;
  return Math.max(0, Math.min(100, score));
}

/** Postuler : étape 1 terminée et au moins un projet ou une certification. */
export function canApply(p: CompletenessInput): boolean {
  return isStep1Complete(p) && (p.projects.length > 0 || p.certificationsCount > 0);
}

/** Durée en mois entiers entre deux dates ISO (fin absente = aujourd'hui). Jamais négative. */
export function durationMonths(start: string | null, end: string | null, today: Date = new Date()): number | null {
  if (!start) return null;
  const s = new Date(start + "T00:00:00Z");
  const e = end ? new Date(end + "T00:00:00Z") : today;
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return null;
  let months = (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + (e.getUTCMonth() - s.getUTCMonth());
  if (e.getUTCDate() < s.getUTCDate()) months -= 1;
  return Math.max(0, months);
}
