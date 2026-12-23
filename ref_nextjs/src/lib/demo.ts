/** Comptes de démonstration (créés par npm run demo:seed). */
export const DEMO_DOMAIN = "demo.pfematch.invalid";
export const DEMO_ACCOUNTS = {
  student: `etudiant-1@${DEMO_DOMAIN}`,
} as const;

/** Mot de passe présent et, en production, activation explicite. */
export function demoLoginEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (!env.DEMO_PASSWORD) return false;
  return env.NODE_ENV !== "production" || env.DEMO_LOGIN_ENABLED === "true";
}
