/** Phase 9 contre Supabase : projet privé prouvé par une démo, profil sans certification qui postule, dictionnaire réel. */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { computeAndStoreScore, loadCandidate } from "@/lib/scoring/load";
import { loadPrefillDictionary } from "@/lib/prefill/dictionary";
import { parseOfferText } from "@/lib/prefill/offer";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);
let has0009 = false;
if (hasEnv) {
  has0009 = !(await admin.from("student_projects").select("demo_url").limit(1)).error;
  if (!has0009) console.warn("[phase9.db.test] migration 0009 non appliquée : test projet privé ignoré");
}
const RUN = randomUUID().slice(0, 8);
const users: string[] = [];
async function user(role: "student" | "company") {
  const email = `p9-${role}-${RUN}-${randomUUID().slice(0, 6)}@test.pfematch.invalid`;
  const password = `P9-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  if (error) throw error;
  users.push(data.user.id);
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const client = createClient(URL!, ANON!, { auth: { persistSession: false } });
  await signInRetry(client, { email, password });
  return { id: data.user.id, client };
}

describe.skipIf(!hasEnv)("Phase 9 de bout en bout", () => {
  let student: Awaited<ReturnType<typeof user>>;
  let companyId = "";
  let offerId = "";

  beforeAll(async () => {
    const rh = await user("company");
    student = await user("student");
    const { data: c } = await admin.from("companies").insert({ name: `P9 ${RUN}`, source: `test_${RUN}` }).select("id").single();
    companyId = c!.id;
    await admin.from("company_members").insert({ company_id: companyId, profile_id: rh.id });
    const { data: o } = await rh.client.from("pfe_offers").insert({ company_id: companyId, created_by: rh.id, slug: `p9-${RUN}`, title: "PFE" }).select("id").single();
    offerId = o!.id;
    await rh.client.from("offer_project_rules").insert({ offer_id: offerId, criterion: "required_tool", skill_id: "custom:python", points: 3 });
    await rh.client.from("offer_cert_rules").insert([1, 2, 3].map((tier) => ({ offer_id: offerId, category_id: "cloud", tier, points: [5, 3, 1][tier - 1] })));
    await rh.client.from("offer_cert_settings").insert({ offer_id: offerId });
    await rh.client.from("offer_weights").insert({ offer_id: offerId, w_projects: 70, w_certifications: 30, w_experiences: 0 });
    await rh.client.from("pfe_offers").update({ status: "published" }).eq("id", offerId);
  });

  afterAll(async () => {
    if (offerId) await admin.from("pfe_offers").delete().eq("id", offerId);
    if (companyId) await admin.from("companies").delete().eq("id", companyId);
    for (const id of users) await admin.auth.admin.deleteUser(id);
  });

  it.skipIf(!has0009)("projet à code privé avec démo déployée : niveau 1, compétence vérifiée", async () => {
    const { error } = await student.client.from("student_projects").insert({
      student_id: student.id, name: "Appli privée", declared_skills: ["custom:python"], demo_url: "https://demo.exemple.ma",
    });
    expect(error).toBeNull();
    const c = await loadCandidate(student.client, student.id);
    expect(c.projects[0].proofTier).toBe(1);
    expect(c.projects[0].skills[0]).toMatchObject({ skill_id: "custom:python", evidence: "proven", confidence: 1 });
  });

  it("profil sans aucune certification : postule et reçoit 0 point en certifications", async () => {
    if (!has0009) await student.client.from("student_projects").insert({ student_id: student.id, name: "Appli", declared_skills: ["custom:python"] });
    const { data: app, error } = await student.client.from("applications").insert({ offer_id: offerId, student_id: student.id }).select("id").single();
    expect(error).toBeNull();
    const r = await computeAndStoreScore(admin, app!.id);
    expect(r.points.certifications.obtained).toBe(0);
    expect(r.total).toBe(70);
    expect((await admin.from("student_certifications").select("id").eq("student_id", student.id)).data).toEqual([]);
  });

  it("dictionnaire réel : remplissage intelligent à partir d'une fiche collée", async () => {
    const d = parseOfferText("Poste : Développeur Python (PFE)\nRabat, 6 mois\nCompétences : Python, Docker\nUn plus : Kubernetes", await loadPrefillDictionary(admin));
    expect(d.required_tools.map((t) => t.skill_id)).toEqual(expect.arrayContaining(["custom:python", "custom:docker"]));
    expect(d.desired_tools.map((t) => t.skill_id)).toContain("custom:kubernetes");
    expect(d.city).toBe("Rabat");
  });
});
