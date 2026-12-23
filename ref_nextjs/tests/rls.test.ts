/**
 * Test RLS automatisé (critère d'acceptation Phase 1) contre le projet Supabase réel.
 * Crée deux étudiants et une entreprise temporaires (clé service), vérifie l'isolement, puis les supprime.
 * Ignoré si les variables Supabase manquent ou si le schéma n'est pas appliqué.
 */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);

const admin = hasEnv
  ? createClient(URL!, SERVICE!, { auth: { persistSession: false, autoRefreshToken: false } })
  : (null as unknown as SupabaseClient);

let schemaReady = false;
if (hasEnv) {
  // Pas de requête HEAD : elle ne signale pas une table absente.
  const { error } = await admin.from("consents").select("id").limit(1);
  schemaReady = !error;
  if (error) console.warn(`[rls.test] schéma absent (${error.message}) : test ignoré`);
}

type TestUser = { id: string; email: string; client: SupabaseClient };
const PASSWORD = `Rls-${randomUUID()}`;
const created: string[] = [];

async function makeUser(role: "student" | "company"): Promise<TestUser> {
  const email = `rls-${role}-${randomUUID().slice(0, 8)}@test.pfematch.invalid`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    app_metadata: { role },
    user_metadata: { full_name: `RLS ${role}` },
  });
  if (error) throw error;
  created.push(data.user.id);
  // Mise à jour explicite : déclenche on_auth_user_role_updated (migration 0004).
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const { data: prof } = await admin.from("profiles").select("role").eq("id", data.user.id).single();
  if (prof?.role !== role) {
    throw new Error(`profil ${prof?.role} au lieu de ${role} : appliquer supabase/migrations/0004_auth_role_sync.sql`);
  }
  const client = createClient(URL!, ANON!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: e2 } = await signInRetry(client, { email, password: PASSWORD });
  if (e2) throw e2;
  return { id: data.user.id, email, client };
}

describe.skipIf(!hasEnv || !schemaReady)("RLS : isolement des étudiants", () => {
  let a: TestUser;
  let b: TestUser;
  let company: TestUser;
  let projectA: string;

  beforeAll(async () => {
    [a, b, company] = await Promise.all([makeUser("student"), makeUser("student"), makeUser("company")]);

    // L'étudiant A crée ses propres données via son client (RLS appliquée).
    const consent = await a.client.from("consents").insert({ profile_id: a.id, purpose: "recruitment_matching", policy_version: "test" });
    expect(consent.error).toBeNull();
    const sp = await a.client.from("student_profiles").update({ field: "data science" }).eq("profile_id", a.id);
    expect(sp.error).toBeNull();
    const proj = await a.client.from("student_projects").insert({ student_id: a.id, name: "Projet A" }).select("id").single();
    expect(proj.error).toBeNull();
    projectA = proj.data!.id;
    const cert = await a.client.from("student_certifications").insert({ student_id: a.id, raw_name: "Cert A" });
    expect(cert.error).toBeNull();
    const exp = await a.client.from("student_experiences").insert({ student_id: a.id, company_name: "Entreprise A" });
    expect(exp.error).toBeNull();
  });

  afterAll(async () => {
    if (!hasEnv) return;
    for (const id of created) await admin.auth.admin.deleteUser(id); // cascade sur toutes les données
  });

  it("le déclencheur crée le profil avec le rôle attendu", async () => {
    const { data } = await a.client.from("profiles").select("role").eq("id", a.id).single();
    expect(data?.role).toBe("student");
    const { data: c } = await company.client.from("profiles").select("role").eq("id", company.id).single();
    expect(c?.role).toBe("company");
  });

  it("A lit ses propres lignes", async () => {
    const { data } = await a.client.from("student_projects").select("id");
    expect(data?.map((r) => r.id)).toEqual([projectA]);
  });

  const studentTables: [string, string][] = [
    ["profiles", "id"],
    ["student_profiles", "profile_id"],
    ["student_projects", "student_id"],
    ["student_certifications", "student_id"],
    ["student_experiences", "student_id"],
    ["consents", "profile_id"],
    ["applications", "student_id"],
    ["score_results", "student_id"],
  ];

  it.each(studentTables)("B ne lit aucune ligne de A dans %s", async (table, col) => {
    const { data, error } = await b.client.from(table).select("*").eq(col, a.id);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("B ne voit aucune ligne d'un autre étudiant, même sans filtre", async () => {
    for (const [table, col] of studentTables) {
      const { data } = await b.client.from(table).select(col);
      for (const row of (data ?? []) as unknown as Record<string, string>[]) expect(row[col]).toBe(b.id);
    }
  });

  it("une entreprise sans candidature ne voit pas les données de A", async () => {
    for (const [table, col] of studentTables) {
      const { data } = await company.client.from(table).select("*").eq(col, a.id);
      expect(data ?? []).toEqual([]);
    }
  });

  it("B ne peut ni modifier ni supprimer les lignes de A", async () => {
    const upd = await b.client.from("student_projects").update({ name: "pirate" }).eq("id", projectA).select();
    expect(upd.data ?? []).toEqual([]);
    const del = await b.client.from("student_projects").delete().eq("id", projectA).select();
    expect(del.data ?? []).toEqual([]);
    const { data } = await admin.from("student_projects").select("name").eq("id", projectA).single();
    expect(data?.name).toBe("Projet A");
  });

  it("B ne peut pas insérer une ligne au nom de A", async () => {
    const { error } = await b.client.from("student_projects").insert({ student_id: a.id, name: "usurpation" });
    expect(error).not.toBeNull();
  });

  it("un étudiant ne peut pas changer son rôle", async () => {
    const { error } = await a.client.from("profiles").update({ role: "admin" }).eq("id", a.id);
    expect(error).not.toBeNull();
    const { data } = await admin.from("profiles").select("role").eq("id", a.id).single();
    expect(data?.role).toBe("student");
  });

  it("le téléphone des entreprises importées n'est pas lisible côté client", async () => {
    const { error } = await a.client.from("companies").select("phone").limit(1);
    expect(error).not.toBeNull();
  });

  it("les référentiels sont lisibles en anonyme mais pas modifiables", async () => {
    const anon = createClient(URL!, ANON!, { auth: { persistSession: false } });
    const { count } = await anon.from("categories").select("category_id", { count: "exact" });
    expect(count).toBe(12);
    const { error } = await a.client.from("categories").insert({ category_id: "x", label_fr: "x", label_en: "x" });
    expect(error).not.toBeNull();
  });
});
