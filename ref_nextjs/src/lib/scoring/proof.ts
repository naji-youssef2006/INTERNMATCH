/**
 * Niveaux de preuve d'un projet (phase 9) : un projet à code privé peut être prouvé sans dépôt public.
 * Pur, déterministe. La confiance sert de multiplicateur en mode final et de poids dans l'indice de preuve.
 */
export type ProofTier = 1 | 2 | 3 | 4;

/** Confiance par niveau (1 = vérifié). */
export const PROOF_TIER_CONFIDENCE: Record<ProofTier, number> = { 1: 1, 2: 0.75, 3: 0.45, 4: 0.2 };
export const ARCHITECTURE_MIN_CHARS = 80;
export const ATTESTATION_MIN_CHARS = 10;

export type ProofInput = {
  repo_status?: string | null; source_url?: string | null; demo_url?: string | null; video_url?: string | null;
  architecture?: string | null; attestation_ref?: string | null;
};

export type ProofResult = { tier: ProofTier; confidence: number; reason: string };

const has = (v: string | null | undefined, min = 1) => (v?.trim().length ?? 0) >= min;

export function projectProofTier(p: ProofInput): ProofResult {
  const r = (tier: ProofTier, reason: string): ProofResult => ({ tier, confidence: PROOF_TIER_CONFIDENCE[tier], reason });
  if (p.repo_status === "ok") return r(1, "dépôt GitHub public vérifié");
  if (has(p.demo_url)) return r(1, "démo déployée");
  if (has(p.attestation_ref, ATTESTATION_MIN_CHARS)) return r(1, "attestation d'encadrant ou d'entreprise");
  if (has(p.video_url) && has(p.architecture, ARCHITECTURE_MIN_CHARS)) return r(2, "vidéo de démonstration et architecture technique");
  if (has(p.source_url) || has(p.video_url) || has(p.architecture, ARCHITECTURE_MIN_CHARS)) return r(3, "lien ou description technique sans preuve complète");
  return r(4, "texte déclaratif");
}
