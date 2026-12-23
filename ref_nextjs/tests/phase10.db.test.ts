/** Phase 10 contre Supabase : outils pertinents chargés depuis le référentiel, pourcentages modifiés => classement recalculé. */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { computeAndStoreScore, loadOfferRules, recomputeOffer } from "@/lib/scoring/load";
import { loadRankedCandidates } from "@/lib/company/candidates";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);
const RUN = randomUUID().slice(0, 8);
const users: string[] = [];
async function user(role: "student" | "company") {
  const email = `p10-${role}-${RUN}-${randomUUID().slice(0, 6)}@test.pfematch.invalid`;
  const password = `P10-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  if (error) throw error;
  users.push(data.user.id);
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const client = createClient(URL!, ANON!, { auth: { persistSession: false } });
  await signInRetry(client, { email, password });
  return { id: data.user.id, client };
}

describe.skipIf(!hasEnv)("Phase 10 de bout en bout", () => {
  let rh: Awaited<ReturnType<typeof user>>;
  let specialist: Awaited<ReturnType<typeof user>>;
  let broad: Awaited<ReturnType<typeof user>>;
  let companyId = "";
  let offerId = "";

  beforeAll(async () => {
    [rh, specialist, broad] = await Promise.all([user("company"), user("student"), user("student")]);
    const { data: c } = await admin.from("companies").insert({ name: `P10 ${RUN}`, source: `test_${RUN}` }).select("id").single();
    companyId = c!.id;
    await admin.from("company_members").insert({ company_id: companyId, profile_id: rh.id });
    const { data: o } = await rh.client.from("pfe_offers").insert({ company_id: companyId, created_by: rh.id, slug: `p10-${RUN}`, title: "PFE Dev" }).select("id").single();
    offerId = o!.id;
    await rh.client.from("offer_project_rules").insert([
      { offer_id: offerId, criterion: "required_tool", skill_id: "custom:python", points: 3 },
      { offer_id: offerId, criterion: "required_tool", skill_id: "custom:django", points: 3 },
    ]);
    await rh.client.from("offer_cert_rules").insert([1, 2, 3].map((tier) => ({ offer_id: offerId, category_id: "cloud", tier, points: [5, 3, 1][tier - 1] })));
    await rh.client.from("offer_cert_settings").insert({ offer_id: offerId, cap_points: 5 });
    await rh.client.from("offer_weights").insert({ offer_id: offerId, w_projects: 80, w_certifications: 20, w_experiences: 0 });
    await rh.client.from("pfe_offers").update({ status: "published" }).eq("id", offerId);
    // « specialist » : Python seul ; « broad » : Python + outils pertinents (même catégorie), sans Django.
    const proven = async (s: { id: string; client: SupabaseClient }, skills: string[]) => {
      const { data: p } = await s.client.from("student_projects").insert({ student_id: s.id, name: "Projet" }).select("id").single();
      await admin.from("project_evidence").insert(skills.map((skill_id) => ({ project_id: p!.id, skill_id, signal_type: "dependency" })));
    };
    await proven(specialist, ["custom:python"]);
    await proven(broad, ["custom:python", "custom:java", "custom:typescript", "custom:react", "custom:flask"]);
    for (const s of [specialist, broad]) {
      const { data: a } = await s.client.from("applications").insert({ offer_id: offerId, student_id: s.id }).select("id").single();
      await computeAndStoreScore(admin, a!.id);
    }
  });

  afterAll(async () => {
    if (offerId) await admin.from("pfe_offers").delete().eq("id", offerId);
    if (companyId) await admin.from("companies").delete().eq("id", companyId);
    for (const id of users) await admin.auth.admin.deleteUser(id);
  });

  it("les outils pertinents sont déduits des catégories des outils de l'offre", async () => {
    const rules = await loadOfferRules(admin, offerId);
    expect(rules.projects.relatedTools).toEqual(expect.arrayContaining(["custom:java", "custom:react"]));
    expect(rules.projects.relatedTools).not.toContain("custom:python");
  });

  it("les outils pertinents supplémentaires font monter le score", async () => {
    const rows = await loadRankedCandidates(rh.client, offerId);
    const byId = new Map(rows.map((r) => [r.studentId, r.score!.total]));
    expect(byId.get(broad.id)!).toBeGreaterThan(byId.get(specialist.id)!);
    expect(byId.get(broad.id)!).toBeLessThanOrEqual(100);
  });

  it("changer les pourcentages recalcule les scores", async () => {
    const before = (await loadRankedCandidates(rh.client, offerId)).find((r) => r.studentId === broad.id)!.score!.total;
    await rh.client.from("offer_weights").update({ w_projects: 50, w_certifications: 50 }).eq("offer_id", offerId);
    expect(await recomputeOffer(admin, offerId)).toBe(2);
    const after = (await loadRankedCandidates(rh.client, offerId)).find((r) => r.studentId === broad.id)!.score!.total;
    expect(after).toBeLessThan(before);
  });
});
