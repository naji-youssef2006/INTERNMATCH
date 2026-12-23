import { z } from "zod";

// Variables lisibles côté navigateur (préfixe NEXT_PUBLIC_).
// Accès littéral obligatoire pour que Next.js les intègre au bundle client.
const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20),
});

export type PublicEnv = z.infer<typeof publicSchema>;

export function getPublicEnv(): PublicEnv {
  const parsed = publicSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
  if (!parsed.success) {
    throw new Error(
      "Variables Supabase publiques manquantes ou invalides : " +
        parsed.error.issues.map((i) => i.path.join(".")).join(", "),
    );
  }
  return parsed.data;
}

/** Présence des variables (jamais leur valeur) : utilisé par la page d'état. */
export function envPresence(): Record<string, boolean> {
  const names = [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
    "GITHUB_TOKEN",
    "VERIFICATION_ENABLED",
    "APP_BASE_URL",
  ];
  return Object.fromEntries(names.map((n) => [n, Boolean(process.env[n])]));
}

export function isVerificationEnabled(): boolean {
  return process.env.VERIFICATION_ENABLED === "true";
}
