/** Phase 8 de bout en bout : simulateur en lecture seule, sans fuite RLS ; indice de preuve enregistré avec le score. */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { computeAndStoreScore } from "@/lib/scoring/load";
import { buildSuggestions, cohortSummary, loadWhatIfContext, simulateWhatIf } from "@/lib/whatif";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);
const RUN = randomUUID().slice(0, 8);
const users: string[] = [];

async function user(role: "student" | "company") {
  const email = `wi-${role}-${RUN}-${randomUUID().slice(0, 6)}@test.pfematch.invalid`;
  const password = `Wi-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  if (error) throw error;
  users.push(data.user.id);
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const client = createClient(URL!, ANON!, { auth: { persistSession: false } });
  await signInRetry(client, { email, password });
  return { id: data.user.id, client };
}

const counts = async (studentId: string, offerId: string) => Promise.all([
  admin.from("score_results").select("id", { count: "exact", head: true }).eq("offer_id", offerId).then((r) => r.count),
  admin.from("student_projects").select("id", { count: "exact", head: true }).eq("student_id", studentId).then((r) => r.count),
  admin.from("student_certifications").select("id", { count: "exact", head: true }).eq("student_id", studentId).then((r) => r.count),
  admin.from("applications").select("status").eq("offer_id", offerId).then((r) => JSON.stringify(r.data)),
]);

describe.skipIf(!hasEnv)("Phase 8 : simulateur « Et si... ? »", () => {
  let companyId = "";
  let offerId = "";
  let weak: Awaited<ReturnType<typeof user>>;
  let strong: Awaited<ReturnType<typeof user>>;
  const apps: Record<string, string> = {};

  beforeAll(async () => {
    const rh = await user("company");
    [weak, strong] = await Promise.all([user("student"), user("student")]);
    const { data: c } = await admin.from("companies").insert({ name: `WI ${RUN}`, source: `test_${RUN}` }).select("id").single();
    companyId = c!.id;
    await admin.from("company_members").insert({ company_id: companyId, profile_id: rh.id });
    const { data: o } = await rh.client.from("pfe_offers").insert({ company_id: companyId, created_by: rh.id, slug: `wi-${RUN}`, title: "PFE Python" }).select("id").single();
    offerId = o!.id;
    await rh.client.from("offer_project_rules").insert([
      { offer_id: offerId, criterion: "required_tool", skill_id: "custom:python", points: 3 },
      { offer_id: offerId, criterion: "reliability_signal", value: "public_link", points: 1 },
    ]);
    await rh.client.from("offer_cert_rules").insert([1, 2, 3].map((tier) => ({ offer_id: offerId, category_id: "cloud", tier, points: [5, 3, 1][tier - 1] })));
    await rh.client.from("offer_cert_settings").insert({ offer_id: offerId, cap_points: 5 });
    await rh.client.from("offer_weights").insert({ offer_id: offerId, w_projects: 60, w_certifications: 40, w_experiences: 0 });
    await rh.client.from("pfe_offers").update({ status: "published" }).eq("id", offerId);
    const { data: p } = await strong.client.from("student_projects").insert({ student_id: strong.id, name: "API" }).select("id").single();
    await admin.from("project_evidence").insert({ project_id: p!.id, skill_id: "custom:python", signal_type: "language" });
    for (const s of [weak, strong]) {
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

  it("indice de preuve enregistré avec le score", async () => {
    const { data } = await admin.from("score_results").select("breakdown").eq("application_id", apps[strong.id]).single();
    expect((data!.breakdown as { trust_score: number }).trust_score).toBe(100);
  });

  it("améliore score et rang, sans aucune écriture en base", async () => {
    const before = await counts(weak.id, offerId);
    const ctx = await loadWhatIfContext(weak.client, admin, weak.id, apps[weak.id]);
    expect(cohortSummary(ctx)).toMatchObject({ rank: 2, n: 2 });
    const { data: aws } = await admin.from("certification_catalog").select("cert_id").eq("category_id", "cloud").eq("default_tier", 1).limit(1);
    const res = await simulateWhatIf(ctx, { certIds: [aws![0].cert_id], projects: [{ skills: ["custom:python"], tasks: [], github: true }] }, weak.client);
    expect(res.delta).toBeGreaterThan(0);
    expect(res.rankBefore).toBe(2);
    expect(res.rankAfter).toBe(1);
    const sugg = await buildSuggestions(ctx, weak.client);
    expect(sugg.length).toBeGreaterThan(0);
    for (let i = 1; i < sugg.length; i++) expect(sugg[i - 1].gain).toBeGreaterThanOrEqual(sugg[i].gain);
    expect(await counts(weak.id, offerId)).toEqual(before);
  });

  it("aucune fuite : résultat purement numérique, et impossible de simuler la candidature d'un autre", async () => {
    const ctx = await loadWhatIfContext(weak.client, admin, weak.id, apps[weak.id]);
    const res = await simulateWhatIf(ctx, { certIds: [], projects: [] }, weak.client);
    expect(Object.values(res).every((v) => typeof v === "number")).toBe(true);
    expect(JSON.stringify(res)).not.toContain(strong.id);
    await expect(loadWhatIfContext(weak.client, admin, weak.id, apps[strong.id])).rejects.toThrow();
  });
});
