/** Questions rapides du Coach PFE (importable côté client : aucune dépendance serveur). */
export type Intent = "trends" | "best_lever" | "plan_30" | "weaknesses" | "offers" | "profile";

export const QUICK_QUESTIONS: { id: Intent; label: string }[] = [
  { id: "trends", label: "Que demandent les entreprises de plus en plus ?" },
  { id: "best_lever", label: "Quel est mon meilleur levier pour gagner des places ?" },
  { id: "plan_30", label: "Construis mon plan d'action PFE sur 30 jours" },
  { id: "weaknesses", label: "Analyse mes points faibles face aux offres ouvertes" },
];

export type ToolId = "profile" | "trends" | "offers" | "whatif" | "role" | "knowledge" | "company" | "market" | "groq" | "mentor" | "interview" | "inspector" | "intent";
export const TOOL_LABELS: Record<ToolId, string> = {
  profile: "Profil vérifié", trends: "Radar Tendances Marché", offers: "Offres compatibles", whatif: "Simulateur Et si...?",
  role: "Recommandations par poste", knowledge: "Base de connaissances", company: "Données RH (vos offres)",
  market: "Offres du marché", groq: "Groq RAG", mentor: "Mentor GitHub & code", interview: "Simulation d'entretien", inspector: "Inspection GitHub", intent: "Routage sémantique",
};
export const TOOL_LABELS_EN: Record<ToolId, string> = {
  profile: "Verified profile", trends: "Market trend radar", offers: "Matching offers", whatif: "What-if simulator",
  role: "Role recommendations", knowledge: "Knowledge base", company: "HR data (your offers)",
  market: "Market offers", groq: "Groq RAG", mentor: "GitHub & code mentor", interview: "Interview simulation", inspector: "GitHub inspection", intent: "Semantic routing",
};
