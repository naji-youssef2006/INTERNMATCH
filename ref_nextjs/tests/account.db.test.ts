/** Phase 7 : la suppression de compte efface toutes les données liées (section 15.2). */
import "dotenv/config";
import { describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { deleteAccount, exportAccountData } from "@/lib/account";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);

// Migration 0007 appliquée ? (created_by devenu facultatif)
let has0007 = false;
if (hasEnv) {
  const { data: c } = await admin.from("companies").select("id").limit(1);
  if (c?.length) {
    const probe = await admin.from("pfe_offers").insert({ company_id: c[0].id, slug: `probe-${randomUUID()}`, title: "probe" }).select("id").single();
    has0007 = !probe.error;
    if (probe.data) await admin.from("pfe_offers").delete().eq("id", probe.data.id);
  }
  if (!has0007) console.warn("[account.db.test] migration 0007 non appliquée : test entreprise ignoré");
}

async function makeUser(role: "student" | "company") {
  const { data, error } = await admin.auth.admin.createUser({
    email: `del-${role}-${randomUUID().slice(0, 8)}@test.pfematch.invalid`, password: `Del-${randomUUID()}`, email_confirm: true, app_metadata: { role },
  });
  if (error) throw error;
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  return data.user.id;
}

const STUDENT_TABLES: [string, string][] = [
  ["profiles", "id"], ["consents", "profile_id"], ["student_profiles", "profile_id"], ["student_certifications", "student_id"],
  ["student_projects", "student_id"], ["student_experiences", "student_id"], ["applications", "student_id"], ["score_results", "student_id"],
];

describe.skipIf(!hasEnv)("suppression de compte", () => {
  it("étudiant : export complet, puis effacement de toutes les données liées et journal anonymisé", async () => {
    const id = await makeUser("student");
    await admin.from("consents").insert({ profile_id: id, purpose: "recruitment_matching", policy_version: "test" });
    const { data: p } = await admin.from("student_projects").insert({ student_id: id, name: "P" }).select("id").single();
    await admin.from("project_evidence").insert({ project_id: p!.id, skill_id: "custom:python", signal_type: "language" });
    await admin.from("student_certifications").insert({ student_id: id, raw_name: "X" });
    await admin.from("student_experiences").insert({ student_id: id, company_name: "Y" });
    await admin.from("audit_log").insert({ actor_id: id, action: "test.action" });

    const exported = await exportAccountData(admin, id);
    expect(exported.profile?.id).toBe(id);
    expect(exported.projects).toHaveLength(1);

    expect(await deleteAccount(admin, id)).toEqual({ ok: true });
    for (const [table, col] of STUDENT_TABLES) {
      const { count } = await admin.from(table).select("*", { count: "exact" }).eq(col, id).limit(1);
      expect(count, table).toBe(0);
    }
    expect((await admin.from("project_evidence").select("id").eq("project_id", p!.id)).data).toEqual([]);
    expect((await admin.from("audit_log").select("id").eq("actor_id", id)).data).toEqual([]);
    expect((await admin.auth.admin.getUserById(id)).data.user).toBeNull();
  });

  it.skipIf(!has0007)("recruteur : compte supprimé, offres de l'entreprise conservées sans auteur", async () => {
    const id = await makeUser("company");
    const { data: c } = await admin.from("companies").insert({ name: `Del ${randomUUID().slice(0, 6)}`, claimed_by: id }).select("id").single();
    await admin.from("company_members").insert({ company_id: c!.id, profile_id: id });
    const { data: o } = await admin.from("pfe_offers").insert({ company_id: c!.id, created_by: id, slug: `del-${randomUUID()}`, title: "T" }).select("id").single();
    expect(await deleteAccount(admin, id)).toEqual({ ok: true });
    expect((await admin.from("company_members").select("profile_id").eq("profile_id", id)).data).toEqual([]);
    const { data: offer } = await admin.from("pfe_offers").select("created_by").eq("id", o!.id).single();
    expect(offer?.created_by).toBeNull();
    expect((await admin.from("companies").select("claimed_by").eq("id", c!.id).single()).data?.claimed_by).toBeNull();
    await admin.from("pfe_offers").delete().eq("id", o!.id);
    await admin.from("companies").delete().eq("id", c!.id);
  });
});
