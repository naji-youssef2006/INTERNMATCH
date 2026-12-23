import "server-only";

import { cache } from "react";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ensureProfile, syncProfileRole } from "@/lib/company/ensure";
import { CONSENT_POLICY_VERSION, CONSENT_PURPOSE } from "@/lib/config";
import { isCompanyEmail } from "@/lib/access";

export type Role = "student" | "company";

export type SessionProfile = {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  hasConsented: boolean;
};

/** Utilisateur connecté + profil + état du consentement (null si non connecté). */
/** Mémoïsé par requête (React.cache) : le layout et la page partagent une seule lecture de session. */
export const getSessionProfile = cache(async function getSessionProfile(): Promise<SessionProfile | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const load = () => Promise.all([
    supabase.from("profiles").select("id, email, full_name, role").eq("id", user.id).maybeSingle(),
    supabase
      .from("consents")
      .select("id")
      .eq("profile_id", user.id)
      .eq("purpose", CONSENT_PURPOSE)
      .eq("policy_version", CONSENT_POLICY_VERSION)
      .limit(1)
      .maybeSingle(),
  ]);
  let [{ data: profile }, { data: consent }] = await load();
  if (!profile) {
    // Phase 11 : profil recréé si le déclencheur d'inscription a échoué (évite une boucle de connexion).
    await ensureProfile(createAdminClient(), user).catch(() => undefined);
    [{ data: profile }, { data: consent }] = await load();
  }
  if (!profile) return null;

  // Rôle déduit de l'email vérifié par Supabase Auth (recruteur = email autorisé, sinon candidat), puis
  // resynchronisé en base si besoin pour que la RLS applique la même règle, migration appliquée ou non.
  const role: Role = isCompanyEmail(user.email) ? "company" : "student";
  if (profile.role !== role) {
    await syncProfileRole(createAdminClient(), user, role).catch((e) => console.warn("[auth] synchronisation du rôle impossible", (e as Error)?.message));
  }
  // Email de la session Supabase (source de vérité, identique à celle du proxy) : aucune incohérence de rôle possible.
  return { ...(profile as Omit<SessionProfile, "hasConsented" | "role">), email: user.email ?? (profile.email as string), role, hasConsented: Boolean(consent) };
});
