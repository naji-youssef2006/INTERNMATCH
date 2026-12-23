/** Phase 12 contre Supabase : non-régression RLS (anonyme, inter-étudiants), simulateur en lecture seule, recommandations réelles. */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { computeAndStoreScore } from "@/lib/scoring/load";
import { loadWhatIfContext, simulateDetailed } from "@/lib/whatif";
import { loadOfferContexts } from "@/lib/recommendations";
import { buildMarketRecommendations } from "@/lib/market";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);
const RUN = randomUUID().slice(0, 8);
const users: string[] = [];
async function user(role: "student" | "company") {
  const email = `p12-${role}-${RUN}-${randomUUID().slice(0, 6)}@test.pfematch.invalid`;
  const password = `P12-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  if (error) throw error;
  users.push(data.user.id);
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const client = createClient(URL!, ANON!, { auth: { persistSession: false } });
  await signInRetry(client, { email, password });
  return { id: data.user.id, client };
}

const SENSITIVE = ["profiles", "consents", "student_profiles", "student_certifications", "student_projects", "project_evidence",
  "student_experiences", "applications", "score_results", "human_decisions", "audit_log", "llm_cache", "company_members"];

describe.skipIf(!hasEnv)("Phase 12 de bout en bout", () => {
  let weak: Awaited<ReturnType<typeof user>>;
  let strong: Awaited<ReturnType<typeof user>>;
  let companyId = "";
  let offerId = "";
  const apps: Record<string, string> = {};

  beforeAll(async () => {
    const rh = await user("company");
    [weak, strong] = await Promise.all([user("student"), user("student")]);
    const { data: c } = await admin.from("companies").insert({ name: `P12 ${RUN}`, source: `test_${RUN}` }).select("id").single();
    companyId = c!.id;
    await admin.from("company_members").insert({ company_id: companyId, profile_id: rh.id });
    const { data: o } = await rh.client.from("pfe_offers").insert({ company_id: companyId, created_by: rh.id, slug: `p12-${RUN}`, title: "PFE Cloud Python", domain_category_id: "cloud" }).select("id").single();
    offerId = o!.id;
    await rh.client.from("offer_project_rules").insert({ offer_id: offerId, criterion: "required_tool", skill_id: "custom:python", points: 3 });
    await rh.client.from("offer_cert_rules").insert([1, 2, 3].map((tier) => ({ offer_id: offerId, category_id: "cloud", tier, points: [5, 3, 1][tier - 1] })));
    await rh.client.from("offer_cert_settings").insert({ offer_id: offerId, cap_points: 5 });
    await rh.client.from("offer_weights").insert({ offer_id: offerId, w_projects: 50, w_certifications: 50, w_experiences: 0 });
    await rh.client.from("pfe_offers").update({ status: "published" }).eq("id", offerId);
    const { data: p } = await strong.client.from("student_projects").insert({ student_id: strong.id, name: "Secret", description: "donnée privée" }).select("id").single();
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

  it("RLS : un visiteur anonyme ne lit aucune table sensible", async () => {
    const anon = createClient(URL!, ANON!, { auth: { persistSession: false } });
    for (const t of SENSITIVE) {
      const { data } = await anon.from(t).select("*").limit(1);
      expect(data ?? [], t).toEqual([]);
    }
  });

  it("RLS : un étudiant ne voit ni le score ni le projet d'un autre", async () => {
    expect((await weak.client.from("score_results").select("id").eq("application_id", apps[strong.id])).data).toEqual([]);
    expect((await weak.client.from("student_projects").select("id").eq("student_id", strong.id)).data).toEqual([]);
  });

  it("simulation détaillée : améliore le rang, aucune écriture, aucune donnée d'autrui", async () => {
    // Comptes limités aux données de ce test (les autres fichiers de tests tournent en parallèle).
    const n = (q: PromiseLike<{ count: number | null }>) => Promise.resolve(q).then((r) => r.count);
    const count = async () => Promise.all([
      n(admin.from("score_results").select("*", { count: "exact", head: true }).eq("offer_id", offerId)),
      n(admin.from("applications").select("*", { count: "exact", head: true }).eq("offer_id", offerId)),
      n(admin.from("student_projects").select("*", { count: "exact", head: true }).eq("student_id", weak.id)),
      n(admin.from("student_certifications").select("*", { count: "exact", head: true }).eq("student_id", weak.id)),
      n(admin.from("audit_log").select("*", { count: "exact", head: true }).eq("actor_id", weak.id)),
    ]);
    const before = await count();
    const ctx = await loadWhatIfContext(weak.client, admin, weak.id, apps[weak.id]);
    const { data: cert } = await admin.from("certification_catalog").select("cert_id").eq("category_id", "cloud").eq("default_tier", 1).limit(1);
    const res = await simulateDetailed(ctx, {
      certIds: [cert![0].cert_id], projects: [{ name: "API", skills: ["custom:python"], tasks: [], github: false, proofTier: 2 }],
    }, weak.client);
    expect(res.rankBefore).toBe(2);
    expect(res.rankAfter).toBe(1);
    expect(res.marginal).toHaveLength(2);
    expect(res.marginal[0].gain).toBeGreaterThanOrEqual(res.marginal[1].gain);
    const json = JSON.stringify(res);
    expect(json).not.toContain(strong.id);
    expect(json).not.toContain("Secret");
    expect(json).not.toContain("donnée privée");
    expect(await count()).toEqual(before);
  });

  it("recommandations du marché sur les offres ouvertes réelles", async () => {
    const ctx = await loadOfferContexts(weak.client, weak.id, { openOnly: true });
    const mine = ctx.offers.filter((o) => o.id === offerId);
    expect(mine).toHaveLength(1);
    const { data: catalog } = await admin.from("certification_catalog").select("cert_id, name, issuer_id, category_id, default_tier, level").eq("category_id", "cloud").lte("default_tier", 2).limit(50);
    const rec = buildMarketRecommendations({
      offers: mine.map((o) => ({ id: o.id, title: o.title, domain: o.domain, profile_mode: o.profile_mode, rules: o.rules })),
      candidate: ctx.candidate, cfg: ctx.cfg, heldCertIds: [], catalog: (catalog ?? []).map((c) => ({ ...c, issuer: null })),
    });
    expect(rec.certifications.length).toBeGreaterThan(0);
    expect(rec.certifications[0].avgGain).toBeCloseTo(50, 9);
    expect(rec.projects[0].skills.map((s) => s.skill_id)).toContain("custom:python");
  });
});
