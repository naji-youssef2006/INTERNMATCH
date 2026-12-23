/**
 * Phase 4 de bout en bout : l'exemple 8.6 reconstruit en base (offre, règles, candidat, catalogue réel),
 * candidature sous RLS, score calculé par les mêmes chargeurs que l'application et enregistré dans score_results.
 */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { computeAndStoreScore } from "@/lib/scoring/load";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);
const DP900 = "microsoft-certified-azure-data-fundamentals-dp-900";
const DBT = "dbt-analytics-engineering-certification";

let ready = false;
if (hasEnv) {
  const { data } = await admin.from("certification_catalog").select("cert_id").in("cert_id", [DP900, DBT]);
  const { data: sk } = await admin.from("skills").select("skill_id").in("skill_id", ["custom:python", "custom:sql", "custom:docker", "custom:apache-airflow"]);
  ready = data?.length === 2 && sk?.length === 4;
  if (!ready) console.warn("[scoring.db.test] ignoré : catalogue ou compétences absents");
}

const RUN = randomUUID().slice(0, 8);
const users: string[] = [];
async function user(role: "student" | "company") {
  const email = `score-${role}-${RUN}-${randomUUID().slice(0, 6)}@test.pfematch.invalid`;
  const password = `Sc-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  if (error) throw error;
  users.push(data.user.id);
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const client = createClient(URL!, ANON!, { auth: { persistSession: false } });
  await signInRetry(client, { email, password });
  return { id: data.user.id, client };
}

describe.skipIf(!ready)("Phase 4 : score de bout en bout", () => {
  let companyId = "";
  let offerId = "";
  let student: { id: string; client: SupabaseClient };
  let other: { id: string; client: SupabaseClient };
  let rh: { id: string; client: SupabaseClient };

  beforeAll(async () => {
    [student, other, rh] = await Promise.all([user("student"), user("student"), user("company")]);
    const { data: c } = await admin.from("companies").insert({ name: `Test ${RUN}`, source: `test_${RUN}` }).select("id").single();
    companyId = c!.id;
    await admin.from("company_members").insert({ company_id: companyId, profile_id: rh.id });

    // Le RH crée l'offre et ses règles sous RLS.
    const { data: o, error } = await rh.client.from("pfe_offers")
      .insert({ company_id: companyId, created_by: rh.id, slug: `test-${RUN}`, title: "Data Engineer junior (PFE)", status: "draft" })
      .select("id").single();
    expect(error).toBeNull();
    offerId = o!.id;
    const ins = async (table: string, rows: object[]) => expect((await rh.client.from(table).insert(rows)).error).toBeNull();
    await ins("offer_project_rules", [
      { offer_id: offerId, criterion: "required_tool", skill_id: "custom:python", points: 3 },
      { offer_id: offerId, criterion: "required_tool", skill_id: "custom:sql", points: 3 },
      { offer_id: offerId, criterion: "desired_tool", skill_id: "custom:docker", points: 1 },
      { offer_id: offerId, criterion: "desired_tool", skill_id: "custom:apache-airflow", points: 1 },
      { offer_id: offerId, criterion: "task", value: "build_pipelines", points: 2 },
      { offer_id: offerId, criterion: "task", value: "clean_data", points: 2 },
      { offer_id: offerId, criterion: "reliability_signal", value: "public_link", points: 1 },
      { offer_id: offerId, criterion: "reliability_signal", value: "active_repo", points: 1 },
    ]);
    await ins("offer_cert_rules", [
      ...["cloud", "data"].flatMap((category_id) => [1, 2, 3].map((tier) => ({ offer_id: offerId, category_id, tier, points: [5, 3, 1][tier - 1] }))),
      { offer_id: offerId, category_id: "data", tier: 2, points: 3, cert_id: DBT },
    ]);
    await ins("offer_cert_settings", [{ offer_id: offerId, cap_points: 10, max_certs_per_category: 2, expired_factor: 0.5 }]);
    await ins("offer_experience_rules", [
      { offer_id: offerId, criterion: "duration", value: "over_24m", points: 5 },
      { offer_id: offerId, criterion: "duration", value: "12_24m", points: 3 },
      { offer_id: offerId, criterion: "duration", value: "under_12m", points: 1 },
      { offer_id: offerId, criterion: "mission", value: "build_pipelines", points: 2 },
      { offer_id: offerId, criterion: "mission", value: "develop_code", points: 2 },
    ]);
    await ins("offer_weights", [{ offer_id: offerId, w_projects: 45, w_certifications: 35, w_experiences: 20 }]);
    expect((await rh.client.from("pfe_offers").update({ status: "published" }).eq("id", offerId)).error).toBeNull();

    // Candidat de référence 8.6 (preuves du dépôt écrites par le serveur).
    const { data: p } = await student.client.from("student_projects")
      .insert({ student_id: student.id, name: "Pipeline", source_url: "https://github.com/x/y", source_type: "github", declared_tasks: ["build_pipelines"] })
      .select("id").single();
    const pushed = new Date(Date.now() - 10 * 86_400_000).toISOString();
    await admin.from("student_projects").update({ repo_status: "ok", repo_meta: { pushed_at: pushed, commits_count: 30 } }).eq("id", p!.id);
    await admin.from("project_evidence").insert(["custom:python", "custom:sql", "custom:docker"].map((skill_id) => ({ project_id: p!.id, skill_id, signal_type: "dependency" })));
    for (const cert_id of [DP900, DBT]) {
      const { data: sc } = await student.client.from("student_certifications").insert({ student_id: student.id, raw_name: cert_id }).select("id").single();
      await admin.from("student_certifications").update({ cert_id, review_status: "validated" }).eq("id", sc!.id);
    }
    const start = new Date(Date.now() - 100 * 86_400_000).toISOString().slice(0, 10);
    const end = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
    await student.client.from("student_experiences").insert({
      student_id: student.id, company_name: "OCP", position_type: "stage", start_date: start, end_date: end, missions: ["build_pipelines", "develop_code"],
    });
  });

  afterAll(async () => {
    if (offerId) await admin.from("pfe_offers").delete().eq("id", offerId);
    if (companyId) await admin.from("companies").delete().eq("id", companyId);
    for (const id of users) await admin.auth.admin.deleteUser(id);
  });

  it("candidature sous RLS puis score 74,47 enregistré avec engine_version et règles", async () => {
    const { data: app, error } = await student.client.from("applications").insert({ offer_id: offerId, student_id: student.id }).select("id").single();
    expect(error).toBeNull();
    const result = await computeAndStoreScore(admin, app!.id);
    expect(Math.round(result.total * 100) / 100).toBe(74.47);
    const { data: stored } = await admin.from("score_results").select("total, engine_version, breakdown").eq("application_id", app!.id).single();
    expect(Number(stored!.total)).toBeCloseTo(74.468, 2);
    expect(stored!.engine_version).toBe("1.0.0");
    expect((stored!.breakdown as { rules: { weights: unknown } }).rules.weights).toEqual({ projects: 45, certifications: 35, experiences: 20 });
  });

  it("le candidat voit son score, un autre étudiant non, le RH de l'offre oui", async () => {
    expect((await student.client.from("score_results").select("id").eq("offer_id", offerId)).data).toHaveLength(1);
    expect((await other.client.from("score_results").select("id").eq("offer_id", offerId)).data).toEqual([]);
    expect((await rh.client.from("score_results").select("id").eq("offer_id", offerId)).data).toHaveLength(1);
  });

  it("le RH voit le profil du candidat qui a postulé ; aucun rejet automatique", async () => {
    expect((await rh.client.from("student_projects").select("id").eq("student_id", student.id)).data).toHaveLength(1);
    const { data } = await admin.from("applications").select("status").eq("offer_id", offerId);
    expect(data?.every((a) => a.status === "submitted")).toBe(true);
  });

  it("un étudiant ne peut pas postuler à une offre non publiée ni modifier les règles", async () => {
    await admin.from("pfe_offers").update({ status: "closed" }).eq("id", offerId);
    expect((await other.client.from("applications").insert({ offer_id: offerId, student_id: other.id })).error).not.toBeNull();
    const { data } = await other.client.from("offer_weights").update({ w_projects: 100 }).eq("offer_id", offerId).select();
    expect(data ?? []).toEqual([]);
  });
});
