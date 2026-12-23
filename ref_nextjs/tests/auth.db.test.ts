/** Auth contre Supabase : le rôle est aligné sur la règle d'accès sans dépendre de la migration 0011 (RLS comprise). */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { roleForUser, syncProfileRole } from "@/lib/company/ensure";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const users: string[] = [];

describe.skipIf(!hasEnv)("synchronisation du rôle (indépendante de la migration)", () => {
  const admin = createClient(URL!, SERVICE!, { auth: { persistSession: false } });
  afterAll(async () => { for (const id of users) await admin.auth.admin.deleteUser(id); });

  it("un compte non autorisé marqué « company » devient candidat, en base comme sous RLS", async () => {
    const email = `auth-${randomUUID().slice(0, 8)}@test.pfematch.invalid`;
    const password = `A-${randomUUID()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role: "company" } });
    if (error) throw error;
    users.push(data.user.id);
    await admin.from("profiles").update({ role: "company" }).eq("id", data.user.id); // état « avant migration »
    expect(roleForUser(data.user)).toBe("student");

    await syncProfileRole(admin, data.user);

    const [{ data: p }, { data: sp }, { data: u }] = await Promise.all([
      admin.from("profiles").select("role").eq("id", data.user.id).single(),
      admin.from("student_profiles").select("profile_id").eq("profile_id", data.user.id).maybeSingle(),
      admin.auth.admin.getUserById(data.user.id),
    ]);
    expect(p?.role).toBe("student");
    expect(sp?.profile_id).toBe(data.user.id);
    expect(u.user?.app_metadata.role).toBe("student");

    // La RLS applique la même règle : l'étudiant peut créer son projet.
    const c = createClient(URL!, ANON!, { auth: { persistSession: false } });
    await signInRetry(c, { email, password });
    const ins = await c.from("student_projects").insert({ student_id: data.user.id, name: "Projet test" }).select("id").single();
    expect(ins.error).toBeNull();
  });
});
