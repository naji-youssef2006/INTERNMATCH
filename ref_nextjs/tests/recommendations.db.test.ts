/** Phase 6 de bout en bout : offres triées par compatibilité ; un refus donne au plus 5 pistes classées par points perdus. */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { missingCertSuggestions, recommendOffers } from "@/lib/recommendations";
import { computeAndStoreScore } from "@/lib/scoring/load";
import { improvementTips } from "@/lib/feedback";
import type { BreakdownItem, OfferRules, ScoreResult } from "@/lib/scoring/types";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);
const RUN = randomUUID().slice(0, 8);
const users: string[] = [];

async function user(role: "student" | "company") {
  const email = `reco-${role}-${RUN}-${randomUUID().slice(0, 6)}@test.pfematch.invalid`;
  const password = `Rc-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  if (error) throw error;
  users.push(data.user.id);
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const client = createClient(URL!, ANON!, { auth: { persistSession: false } });
  await signInRetry(client, { email, password });
  return { id: data.user.id, client };
}

describe.skipIf(!hasEnv)("Phase 6 : recommandations et retours", () => {
  let companyId = "";
  const offers: Record<string, string> = {};
  let student: Awaited<ReturnType<typeof user>>;
  let rh: Awaited<ReturnType<typeof user>>;

  beforeAll(async () => {
    [student, rh] = await Promise.all([user("student"), user("company")]);
    const { data: c } = await admin.from("companies").insert({ name: `Reco ${RUN}`, source: `test_${RUN}` }).select("id").single();
    companyId = c!.id;
    await admin.from("company_members").insert({ company_id: companyId, profile_id: rh.id });
    for (const [key, skill] of [["python", "custom:python"], ["java", "custom:java"]] as const) {
      const { data: o } = await rh.client.from("pfe_offers").insert({ company_id: companyId, created_by: rh.id, slug: `reco-${key}-${RUN}`, title: `PFE ${key} ${RUN}` }).select("id").single();
      offers[key] = o!.id;
      await rh.client.from("offer_project_rules").insert([
        { offer_id: o!.id, criterion: "required_tool", skill_id: skill, points: 3 },
        { offer_id: o!.id, criterion: "task", value: "develop_code", points: 2 },
        { offer_id: o!.id, criterion: "reliability_signal", value: "public_link", points: 1 },
      ]);
      await rh.client.from("offer_cert_rules").insert([1, 2, 3].map((tier) => ({ offer_id: o!.id, category_id: "cloud", tier, points: [5, 3, 1][tier - 1] })));
      await rh.client.from("offer_cert_settings").insert({ offer_id: o!.id });
      await rh.client.from("offer_experience_rules").insert([
        { offer_id: o!.id, criterion: "mission", value: "develop_code", points: 2 },
        { offer_id: o!.id, criterion: "mission", value: "test_qa", points: 2 },
        { offer_id: o!.id, criterion: "duration", value: "under_12m", points: 1 },
      ]);
      await rh.client.from("offer_weights").insert({ offer_id: o!.id, w_projects: 50, w_certifications: 30, w_experiences: 20 });
      await rh.client.from("pfe_offers").update({ status: "published" }).eq("id", o!.id);
    }
    const { data: p } = await student.client.from("student_projects").insert({ student_id: student.id, name: "API" }).select("id").single();
    await admin.from("project_evidence").insert({ project_id: p!.id, skill_id: "custom:python", signal_type: "language" });
  });

  afterAll(async () => {
    for (const id of Object.values(offers)) await admin.from("pfe_offers").delete().eq("id", id);
    if (companyId) await admin.from("companies").delete().eq("id", companyId);
    for (const id of users) await admin.auth.admin.deleteUser(id);
  });

  it("les offres sont triées par compatibilité décroissante", async () => {
    const recos = (await recommendOffers(student.client, student.id)).filter((r) => Object.values(offers).includes(r.id));
    expect(recos.map((r) => r.id)).toEqual([offers.python, offers.java]);
    expect(recos[0].result.total).toBeGreaterThan(recos[1].result.total);
  });

  it("un refus affiche au plus 5 pistes, classées par points perdus", async () => {
    const { data: app } = await student.client.from("applications").insert({ offer_id: offers.java, student_id: student.id }).select("id").single();
    await computeAndStoreScore(admin, app!.id);
    await rh.client.from("applications").update({ status: "rejected" }).eq("id", app!.id);
    // Lecture côté étudiant (RLS), comme la page « Pourquoi ? ».
    const { data: s } = await student.client.from("score_results").select("*").eq("application_id", app!.id).single();
    const b = s!.breakdown as { items: BreakdownItem[]; points: ScoreResult["points"]; rules: OfferRules };
    const result = { engine_version: s!.engine_version, total: Number(s!.total), s_projects: Number(s!.s_projects), s_certifications: Number(s!.s_certifications), s_experiences: Number(s!.s_experiences), points: b.points, breakdown: b.items };
    const tips = improvementTips(result, b.rules, await missingCertSuggestions(student.client, student.id, b.rules.certifications.categories));
    expect(tips.length).toBeGreaterThan(0);
    expect(tips.length).toBeLessThanOrEqual(5);
    for (let i = 1; i < tips.length; i++) expect(tips[i - 1].lost).toBeGreaterThanOrEqual(tips[i].lost);
    expect(tips[0].criterion).toBe("certification"); // 30 pts perdus
    expect(tips.some((t) => t.text.includes("Java"))).toBe(true);
  });
});
