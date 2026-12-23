/**
 * Accès à l'espace entreprise : réservé aux comptes Supabase Auth dont l'email figure dans la liste autorisée.
 * Tous les autres comptes n'ont que l'espace candidat. Aucun mot de passe ici : l'authentification reste
 * entièrement gérée par Supabase Auth. Même règle en base (migration 0011, table company_allowlist).
 * Pur (importable côté proxy, serveur et tests).
 */
export const DEFAULT_COMPANY_EMAILS = ["naji.youssef2006@gmail.com"] as const;

type Env = Record<string, string | undefined>;
const norm = (e: string | null | undefined) => (e ?? "").trim().toLowerCase();

/** Emails autorisés : COMPANY_EMAILS (séparés par des virgules) ou la valeur par défaut. */
export function companyEmails(env: Env = process.env): string[] {
  const list = (env.COMPANY_EMAILS ?? "").split(",").map(norm).filter(Boolean);
  return list.length ? list : [...DEFAULT_COMPANY_EMAILS];
}
export const isCompanyEmail = (email: string | null | undefined, env: Env = process.env) =>
  Boolean(norm(email)) && companyEmails(env).includes(norm(email));
