/** Listes contrôlées des certifications (section 7). */
export const CATEGORY_LABELS: Record<string, string> = {
  software_development: "Développement logiciel",
  data: "Données",
  ai_ml: "IA et machine learning",
  cloud: "Cloud",
  devops_platform: "DevOps et plateforme",
  systems_infrastructure: "Systèmes et infrastructure",
  networks_telecom: "Réseaux et télécoms",
  cybersecurity: "Cybersécurité",
  it_management_governance: "Gestion et gouvernance IT",
  business_systems: "Systèmes métiers",
  finance_audit_risk: "Finance, audit et risques",
  languages: "Langues",
};

export const LEVELS = ["fondamental", "associate", "professionnel", "expert", "specialite"] as const;
export const EXAM_TYPES = ["proctored_exam", "lab_practical", "course_with_assessment", "course_only"] as const;
export type Level = (typeof LEVELS)[number];
export type ExamType = (typeof EXAM_TYPES)[number];

export const LEVEL_LABELS: Record<Level, string> = {
  fondamental: "Fondamental", associate: "Associate", professionnel: "Professionnel", expert: "Expert", specialite: "Spécialité",
};
export const EXAM_TYPE_LABELS: Record<ExamType, string> = {
  proctored_exam: "Examen surveillé",
  lab_practical: "Examen pratique",
  course_with_assessment: "Cours avec évaluation",
  course_only: "Cours sans évaluation",
};

/** Tier attribué à une certification en attente de validation (section 8.4). */
export const PENDING_TIER = 3;
