/** Phase 5 de bout en bout : changer une pondération recalcule le classement ; aucune action automatique ne refuse. */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { computeAndStoreScore, recomputeOffer } from "@/lib/scoring/load";
import { loadRankedCandidates } from "@/lib/company/candidates";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);
const CERT = "microsoft-certified-azure-data-fundamentals-dp-900";
let ready = false;
if (hasEnv) {
  const { data } = await admin.from("certification_catalog").select("cert_id").eq("cert_id", CERT);
  ready = Boolean(data?.length);
}

const RUN = randomUUID().slice(0, 8);
const users: string[] = [];
async function user(role: "student" | "company") {
  const email = `cand-${role}-${RUN}-${randomUUID().slice(0, 6)}@test.pfematch.invalid`;
  const password = `Cd-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  if (error) throw error;
  users.push(data.user.id);
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const client = createClient(URL!, ANON!, { auth: { persistSession: false } });
  await signInRetry(client, { email, password });
  return { id: data.user.id, client };
}

describe.skipIf(!ready)("Phase 5 : classement, recalcul et décisions", () => {
  let offerId = "";
  let companyId = "";
  let rh: Awaited<ReturnType<typeof user>>;
  let projStudent: Awaited<ReturnType<typeof user>>;
  let certStudent: Awaited<ReturnType<typeof user>>;
  const apps: Record<string, string> = {};

  beforeAll(async () => {
    [rh, projStudent, certStudent] = await Promise.all([user("company"), user("student"), user("student")]);
    const { data: c } = await admin.from("companies").insert({ name: `Cand ${RUN}`, source: `test_${RUN}` }).select("id").single();
    companyId = c!.id;
    await admin.from("company_members").insert({ company_id: companyId, profile_id: rh.id });
    const { data: o } = await rh.client.from("pfe_offers").insert({ company_id: companyId, created_by: rh.id, slug: `cand-${RUN}`, title: "Cloud PFE" }).select("id").single();
    offerId = o!.id;
    await rh.client.from("offer_project_rules").insert({ offer_id: offerId, criterion: "required_tool", skill_id: "custom:python", points: 3 });
    await rh.client.from("offer_cert_rules").insert([1, 2, 3].map((tier) => ({ offer_id: offerId, category_id: "cloud", tier, points: [5, 3, 1][tier - 1] })));
    await rh.client.from("offer_cert_settings").insert({ offer_id: offerId, cap_points: 5, max_certs_per_category: 2, expired_factor: 0.5 });
    await rh.client.from("offer_weights").insert({ offer_id: offerId, w_projects: 80, w_certifications: 20, w_experiences: 0 });
    await rh.client.from("pfe_offers").update({ status: "published" }).eq("id", offerId);

    const { data: p } = await projStudent.client.from("student_projects").insert({ student_id: projStudent.id, name: "API Python" }).select("id").single();
    await admin.from("project_evidence").insert({ project_id: p!.id, skill_id: "custom:python", signal_type: "language" });
    const { data: sc } = await certStudent.client.from("student_certifications").insert({ student_id: certStudent.id, raw_name: "DP-900" }).select("id").single();
    await admin.from("student_certifications").update({ cert_id: CERT, review_status: "validated" }).eq("id", sc!.id);

    for (const s of [projStudent, certStudent]) {
      const { data: a } = await s.client.from("applications").insert({ offer_id: offerId, student_id: s.id }).select("id").single();
      apps[s.id] = a!.id;
      await computeAndStoreScore(admin, a!.id);
    }
  });

  afterAll(async () => {
    if (offerId) await admin.from("pfe_offers").delete().eq("id", offerId);
    if (companyId) await admin.from("companies").delete().eq("id", companyId);
    for (const id of users) await admin.auth.admin.deleteUser(id);
  });

  it("classement initial (Projets 80 %) : le candidat aux projets est premier", async () => {
    const rows = await loadRankedCandidates(rh.client, offerId);
    expect(rows.map((r) => r.studentId)).toEqual([projStudent.id, certStudent.id]);
    expect(rows[0].score?.total).toBe(80);
  });

  it("changer une pondération recalcule le classement", async () => {
    await rh.client.from("offer_weights").update({ w_projects: 20, w_certifications: 80 }).eq("offer_id", offerId);
    expect(await recomputeOffer(admin, offerId)).toBe(2);
    const rows = await loadRankedCandidates(rh.client, offerId);
    expect(rows.map((r) => r.studentId)).toEqual([certStudent.id, projStudent.id]);
    expect(rows[0].score?.total).toBe(80);
    const { count } = await admin.from("score_results").select("id", { count: "exact" }).eq("offer_id", offerId);
    expect(count).toBe(4); // historique conservé
  });

  it("aucune action automatique : tous les statuts restent « submitted »", async () => {
    const { data } = await admin.from("applications").select("status").eq("offer_id", offerId);
    expect(data?.map((a) => a.status)).toEqual(["submitted", "submitted"]);
  });

  it("décision humaine : statut modifié et journalisé par le RH ; un étudiant ne peut pas décider", async () => {
    const appId = apps[projStudent.id];
    expect((await rh.client.from("applications").update({ status: "rejected" }).eq("id", appId)).error).toBeNull();
    expect((await rh.client.from("human_decisions").insert({ application_id: appId, decided_by: rh.id, decision: "rejected", reason: "test" })).error).toBeNull();
    const { data: hd } = await rh.client.from("human_decisions").select("decision").eq("application_id", appId);
    expect(hd?.[0]?.decision).toBe("rejected");
    const upd = await certStudent.client.from("applications").update({ status: "accepted" }).eq("id", apps[certStudent.id]).select();
    expect(upd.data ?? []).toEqual([]);
    expect((await certStudent.client.from("human_decisions").insert({ application_id: apps[certStudent.id], decided_by: certStudent.id, decision: "accepted" })).error).not.toBeNull();
  });
});
