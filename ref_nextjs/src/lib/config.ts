// Constantes applicatives nommées (section 0.4). Les valeurs métier « par défaut »
// (pondérations, points, seuils) sont dans la table app_config (supabase/seed).

/** Version de la politique de confidentialité acceptée à l'écran /consent. */
export const CONSENT_POLICY_VERSION = "2026-01";
/** Finalité du traitement enregistrée dans consents.purpose. */
export const CONSENT_PURPOSE = "recruitment_matching";

/** Permissions GitHub demandées (section 15.2). */
export const GITHUB_OAUTH_SCOPES = "read:user user:email";

/** Routes qui exigent une session. */
export const PROTECTED_PREFIXES = ["/consent", "/student", "/company", "/settings"];
