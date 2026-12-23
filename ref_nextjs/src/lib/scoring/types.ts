/** Types du moteur de score (section 8). Aucune dépendance réseau. */
export const ENGINE_VERSION = "1.0.0";

export type EvidenceLevel = "proven" | "link" | "declared" | "failed";
export type ReliabilitySignal = "public_link" | "active_repo" | "role_specified";
export type Tier = 1 | 2 | 3;
export type ProfileMode = "standard" | "balanced" | "specialist";
export const PROFILE_MODES: ProfileMode[] = ["standard", "balanced", "specialist"];

export type OfferRules = {
  /** Libellés lisibles (affichage des raisons uniquement, sans effet sur le calcul). */
  labels?: Record<string, string>;
  /** Stratégie de profil (phase 8). Absent = standard (comportement historique). */
  profileMode?: ProfileMode;
  weights: { projects: number; certifications: number; experiences: number };
  projects: {
    requiredTools: { skill_id: string; points: number }[];
    desiredTools: { skill_id: string; points: number }[];
    tasks: { task_id: string; points: number }[];
    reliability: { signal: ReliabilitySignal; points: number }[];
    /** Phase 10 : outils pertinents (même catégorie que les outils listés) qui apportent un bonus progressif. */
    relatedTools?: string[];
  };
  certifications: {
    categories: string[];
    /** Points par catégorie et par tier (défaut 5/3/1). */
    tierPoints: Record<string, Partial<Record<Tier, number>>>;
    /** Règles précises : certification ou émetteur dans une catégorie. */
    certRules: { cert_id: string; category_id: string; tier: Tier; points: number }[];
    issuerRules: { issuer_id: string; category_id: string; tier: Tier; points: number }[];
    capPoints: number;
    maxPerCategory: number;
    expiredFactor: number;
  };
  experiences: {
    duration: { over24: number; from12to24: number; under12: number } | null;
    missions: { mission_id: string; points: number }[];
    positionTypes: { value: string; points: number }[];
    sectors: { value: string; points: number }[];
  };
};

export type CandidateProject = {
  id: string;
  name: string;
  /** Compétences : preuve automatique (dépôt) ou déclarée. */
  skills: { skill_id: string; evidence: EvidenceLevel; detail?: string; confidence?: number }[];
  tasks: { task_id: string; evidence: EvidenceLevel; confidence?: number }[];
  /** Phase 9 : niveau de preuve du projet (1 = vérifié ... 4 = déclaratif). */
  proofTier?: 1 | 2 | 3 | 4;
  publicRepo: boolean;
  pushedAt: string | null;
  commits: number;
  isTeam: boolean;
  roleText: string | null;
};

export type CandidateCertification = {
  id: string;
  name: string;
  cert_id: string | null;
  issuer_id: string | null;
  category_id: string | null;
  default_tier: Tier | null;
  pending: boolean;
  verification: EvidenceLevel;
  expires_at: string | null;
};

export type CandidateExperience = {
  id: string;
  label: string;
  months: number;
  missions: string[];
  position_type: string | null;
  sector: string | null;
};

export type Candidate = {
  projects: CandidateProject[];
  certifications: CandidateCertification[];
  experiences: CandidateExperience[];
};

export type ScoringConfig = {
  verificationEnabled: boolean;
  now: Date;
  activeRepo: { maxDaysSincePush: number; minCommits: number };
  roleMinChars: number;
  multipliers: Record<EvidenceLevel, number>;
};

export type BreakdownItem = {
  category: "projects" | "certifications" | "experiences";
  criterion: string;
  key: string;
  points_possible: number;
  points_obtained: number;
  evidence: EvidenceLevel | null;
  /** Point issu d'une preuve vérifiée (indice de preuve). */
  verified?: boolean;
  /** Confiance de la preuve (0 à 1) ; absent = 1 si vérifié, sinon 0. */
  confidence?: number;
  reason: string;
};

export type ScoreResult = {
  engine_version: string;
  total: number;
  s_projects: number;
  s_certifications: number;
  s_experiences: number;
  points: Record<"projects" | "certifications" | "experiences", { obtained: number; max: number }>;
  breakdown: BreakdownItem[];
  /** Phase 8 : total avant stratégie, stratégie appliquée, ajustement et indice de preuve (0 à 100). */
  base_total?: number;
  profile_mode?: ProfileMode;
  profile_adjustment?: number;
  trust_score?: number;
};

export const DEFAULT_CONFIG: Omit<ScoringConfig, "verificationEnabled" | "now"> = {
  activeRepo: { maxDaysSincePush: 180, minCommits: 5 },
  roleMinChars: 20,
  multipliers: { proven: 1, link: 0.6, declared: 0.3, failed: 0 },
};

export const DEFAULT_TIER_POINTS: Record<Tier, number> = { 1: 5, 2: 3, 3: 1 };
