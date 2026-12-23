import type { ExamType } from "./labels";

/**
 * Règle par défaut d'attribution d'un tier (section 7.2), modifiable ensuite par l'admin et le RH :
 * - examen surveillé ou pratique d'un émetteur de référence de la catégorie -> 1
 * - examen surveillé ou pratique d'un autre émetteur reconnu -> 2
 * - cours avec évaluation d'un émetteur fort -> 2 ; autres cours avec évaluation -> 3
 * - cours sans évaluation ou émetteur inconnu -> 3
 */
export function defaultTier(p: {
  examType: ExamType | null;
  categoryId: string;
  issuerTopFor: string[];
  issuerRecognized: boolean;
  strongIssuer?: boolean;
}): 1 | 2 | 3 {
  if (!p.issuerRecognized) return 3;
  if (p.examType === "proctored_exam" || p.examType === "lab_practical") {
    return p.issuerTopFor.includes(p.categoryId) ? 1 : 2;
  }
  if (p.examType === "course_with_assessment") return p.strongIssuer ? 2 : 3;
  return 3;
}
