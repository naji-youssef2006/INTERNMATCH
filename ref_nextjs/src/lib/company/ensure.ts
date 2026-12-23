/**
 * Création automatique des éléments manquants à la connexion (phase 11), avec la clé service, sans jamais
 * élever un rôle : le profil reprend le rôle attribué par le serveur, l'entreprise reste « non vérifiée ».
 */
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { isCompanyEmail } from "@/lib/access";

/** Rôle effectif : « company » uniquement pour un email autorisé ; tout autre compte est candidat. */
export function roleForUser(u: Pick<User, "email">): "student" | "company" {
  return isCompanyEmail(u.email) ? "company" : "student";
}

/**
 * Aligne le rôle en base (profiles.role, utilisé par la RLS, et app_metadata) sur la règle d'accès,
 * sans dépendre de la migration 0011 : recruteur seulement pour l'email autorisé, sinon candidat.
 */
export async function syncProfileRole(admin: SupabaseClient, u: Pick<User, "id" | "email" | "app_metadata">, role: "student" | "company" = roleForUser(u)): Promise<void> {
  if ((u.app_metadata as { role?: string } | undefined)?.role !== role) {
    const { error } = await admin.auth.admin.updateUserById(u.id, { app_metadata: { ...(u.app_metadata ?? {}), role } });
    if (error) throw error;
  }
  const { error } = await admin.from("profiles").update({ role }).eq("id", u.id);
  if (error) throw error;
  if (role === "student") await admin.from("student_profiles").upsert({ profile_id: u.id }, { onConflict: "profile_id", ignoreDuplicates: true });
}

/** Recrée le profil (et la fiche étudiant) si le déclencheur d'inscription n'a pas pu le faire. */
export async function ensureProfile(admin: SupabaseClient, u: User): Promise<void> {
  const { data } = await admin.from("profiles").select("id").eq("id", u.id).maybeSingle();
  if (data) return;
  const role = roleForUser(u);
  const meta = (u.user_metadata ?? {}) as { full_name?: string; name?: string; user_name?: string };
  const name = meta.full_name || meta.name || meta.user_name || (u.email ?? "").split("@")[0] || "Utilisateur";
  await admin.from("profiles").insert({ id: u.id, role, full_name: name, email: u.email ?? "" });
  if (role === "student") await admin.from("student_profiles").upsert({ profile_id: u.id, github_username: meta.user_name ?? null }, { onConflict: "profile_id", ignoreDuplicates: true });
}

export function defaultCompanyName(email: string, fullName?: string | null): string {
  const domain = email.split("@")[1]?.split(".")[0] ?? "";
  const generic = ["gmail", "outlook", "hotmail", "yahoo", "live", "icloud", "proton", "protonmail", ""];
  if (!generic.includes(domain.toLowerCase())) return domain.charAt(0).toUpperCase() + domain.slice(1);
  return fullName ? `Entreprise de ${fullName}` : "Mon entreprise";
}

/** Entreprise du recruteur ; créée (non vérifiée) si absente, pour un accès direct à « Mes offres ». */
export async function ensureCompanyFor(admin: SupabaseClient, profile: { id: string; email: string; full_name?: string | null }): Promise<string> {
  const { data: m } = await admin.from("company_members").select("company_id").eq("profile_id", profile.id).limit(1).maybeSingle();
  if (m?.company_id) return m.company_id;
  // Deux recruteurs du même domaine ne sont jamais rattachés automatiquement à la même fiche (sécurité) :
  // en cas de nom déjà pris (index unique source + nom + ville), un suffixe rend la fiche distincte.
  const base = defaultCompanyName(profile.email, profile.full_name);
  let c: { id: string } | null = null;
  for (let attempt = 0; attempt < 3 && !c; attempt++) {
    const name = attempt === 0 ? base : `${base} (${profile.id.slice(0, 4 + attempt * 2)})`;
    const res = await admin.from("companies")
      .insert({ name, source: "self_registered", claimed_by: profile.id, verified_by_admin: false })
      .select("id").single();
    if (res.data) c = res.data;
    else if (res.error?.code !== "23505") break;
  }
  if (!c) throw new Error("Création de l'entreprise impossible.");
  await admin.from("company_members").insert({ company_id: c.id, profile_id: profile.id, member_role: "owner" });
  await admin.from("audit_log").insert({ actor_id: profile.id, action: "company.auto_created", entity: "companies", entity_id: c.id });
  return c.id;
}

/** N premiers du classement, hors candidatures déjà refusées par un humain. */
export function selectTopN<T extends { rank: number; status: string; applicationId: string }>(rows: T[], n: number): T[] {
  return [...rows].sort((a, b) => a.rank - b.rank).filter((r) => r.status !== "rejected").slice(0, Math.max(0, Math.floor(n)));
}
