/** Droits d'accès et d'effacement (section 15.2). Exécuté côté serveur avec la clé service, après vérification de l'identité. */
import type { SupabaseClient } from "@supabase/supabase-js";

/** Toutes les données personnelles d'un utilisateur (droit d'accès / portabilité). */
export async function exportAccountData(admin: SupabaseClient, userId: string) {
  const by = (table: string, col: string, cols = "*") => admin.from(table).select(cols).eq(col, userId).then((r) => r.data ?? []);
  const [profile, consents, student, certifications, projects, experiences, applications, scores] = await Promise.all([
    admin.from("profiles").select("*").eq("id", userId).maybeSingle().then((r) => r.data),
    by("consents", "profile_id"),
    admin.from("student_profiles").select("*").eq("profile_id", userId).maybeSingle().then((r) => r.data),
    by("student_certifications", "student_id"),
    by("student_projects", "student_id", "*, project_evidence(*)"),
    by("student_experiences", "student_id"),
    by("applications", "student_id"),
    by("score_results", "student_id"),
  ]);
  return {
    exported_at: new Date().toISOString(),
    profile, consents, student_profile: student, certifications, projects, experiences, applications, scores,
  };
}

/**
 * Efface le compte : auth.users -> profiles (cascade sur toutes les données liées),
 * puis anonymise le journal d'audit (actor_id = null). Les offres et décisions de l'entreprise restent, sans auteur.
 */
export async function deleteAccount(admin: SupabaseClient, userId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error: auditError } = await admin.from("audit_log").update({ actor_id: null }).eq("actor_id", userId);
  if (auditError) return { ok: false, error: "Anonymisation du journal impossible." };
  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) return { ok: false, error: "Suppression impossible. Réessayez ou contactez l'équipe." };
  await admin.from("audit_log").insert({ actor_id: null, action: "account.deleted", entity: "profiles", entity_id: null });
  return { ok: true };
}
