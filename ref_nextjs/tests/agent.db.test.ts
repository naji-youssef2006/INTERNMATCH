/** Phase 13 contre Supabase : agent et radar en lecture seule, isolation RLS, aucune pondération confidentielle isolée. */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { computeAndStoreScore } from "@/lib/scoring/load";
import { createAgentTools } from "@/lib/agent/tools";
import { runAgent } from "@/lib/agent/orchestrator";
import { QUICK_QUESTIONS } from "@/lib/agent/quick";
import { loadMarketOffers } from "@/lib/recommendations";
import { marketTrends } from "@/lib/market";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);
const RUN = randomUUID().slice(0, 8);
const users: string[] = [];
async function user(role: "student" | "company") {
  const email = `p13-${role}-${RUN}-${randomUUID().slice(0, 6)}@test.pfematch.invalid`;
  const password = `P13-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  if (error) throw error;
  users.push(data.user.id);
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const client = createClient(URL!, ANON!, { auth: { persistSession: false } });
  await signInRetry(client, { email, password });
  return { id: data.user.id, email, client };
}
const simHref = (_h: unknown, appId: string | null) => (appId ? `/student/applications/${appId}#whatif` : null);

describe.skipIf(!hasEnv)("Phase 13 : Coach PFE et radar de bout en bout", () => {
  let me: Awaited<ReturnType<typeof user>>;
  let other: Awaited<ReturnType<typeof user>>;
  let companyId = "";
  const offers: string[] = [];
  const SECRET = `ProjetSecret-${RUN}`;

  beforeAll(async () => {
    const rh = await user("company");
    [me, other] = await Promise.all([user("student"), user("student")]);
    const { data: c } = await admin.from("companies").insert({ name: `P13 ${RUN}`, source: `test_${RUN}` }).select("id").single();
    companyId = c!.id;
    await admin.from("company_members").insert({ company_id: companyId, profile_id: rh.id });
    for (let i = 0; i < 4; i++) {
      const { data: o } = await rh.client.from("pfe_offers").insert({ company_id: companyId, created_by: rh.id, slug: `p13-${i}-${RUN}`, title: `PFE P13 ${i}`, domain_category_id: "data" }).select("id").single();
      offers.push(o!.id);
      await rh.client.from("offer_project_rules").insert([
        { offer_id: o!.id, criterion: "required_tool", skill_id: "custom:python", points: 3 },
        ...(i < 2 ? [{ offer_id: o!.id, criterion: "required_tool", skill_id: "custom:kubernetes", points: 3 }] : []),
      ]);
      await rh.client.from("offer_weights").insert({ offer_id: o!.id, w_projects: 100, w_certifications: 0, w_experiences: 0 });
      await rh.client.from("pfe_offers").update({ status: "published" }).eq("id", o!.id);
      await admin.from("pfe_offers").update({ published_at: new Date(Date.now() - (i + 1) * 3_600_000).toISOString() }).eq("id", o!.id);
    }
    const { data: p } = await me.client.from("student_projects").insert({ student_id: me.id, name: "API Python" }).select("id").single();
    await admin.from("project_evidence").insert({ project_id: p!.id, skill_id: "custom:python", signal_type: "language" });
    await other.client.from("student_projects").insert({ student_id: other.id, name: SECRET, declared_skills: ["custom:kubernetes"] });
    for (const s of [me, other]) {
      const { data: a } = await s.client.from("applications").insert({ offer_id: offers[0], student_id: s.id }).select("id").single();
      await computeAndStoreScore(admin, a!.id);
    }
  });

  afterAll(async () => {
    for (const id of offers) await admin.from("pfe_offers").delete().eq("id", id);
    if (companyId) await admin.from("companies").delete().eq("id", companyId);
    for (const id of users) await admin.auth.admin.deleteUser(id);
  });

  const counts = () => Promise.all([
    admin.from("score_results").select("*", { count: "exact", head: true }).in("offer_id", offers),
    admin.from("applications").select("*", { count: "exact", head: true }).in("offer_id", offers),
    admin.from("student_projects").select("*", { count: "exact", head: true }).in("student_id", [me.id, other.id]),
    admin.from("student_certifications").select("*", { count: "exact", head: true }).eq("student_id", me.id),
    admin.from("audit_log").select("*", { count: "exact", head: true }).eq("actor_id", me.id),
  ]).then((rs) => rs.map((r) => r.count));

  it("les 4 questions rapides : outils tracés, chiffres calculés, aucune écriture, aucune fuite", async () => {
    const before = await counts();
    const tools = createAgentTools({ db: me.client, admin, studentId: me.id });
    for (const q of QUICK_QUESTIONS) {
      const r = await runAgent(q.label, tools, { simHref });
      expect(r.tools.length).toBeGreaterThan(0);
      expect(r.tools.every((t) => t.ok), JSON.stringify(r.tools)).toBe(true);
      expect(r.answer.sections.length).toBeGreaterThan(0);
      const json = JSON.stringify(r);
      expect(json).not.toContain(other.id);
      expect(json).not.toContain(SECRET);
      expect(json).not.toContain(other.email);
      expect(json).not.toContain(me.email);
    }
    expect(await counts()).toEqual(before);
  });

  it("le profil résumé ne contient que les données de l'étudiant connecté", async () => {
    const p = await createAgentTools({ db: me.client, admin, studentId: me.id }).getStudentProfileSummary();
    expect(p.projects.map((x) => x.name)).toEqual(["API Python"]);
    expect(p.skills).toEqual([{ skill_id: "custom:python", label: expect.any(String), proofTier: 1 }]);
    // Même en demandant le profil d'un autre étudiant, la RLS ne renvoie rien.
    const spy = await createAgentTools({ db: me.client, admin, studentId: other.id }).getStudentProfileSummary();
    expect(spy.projects).toEqual([]);
    expect(spy.applications).toEqual([]);
  });

  it("simulation par l'agent : gain réel, base inchangée", async () => {
    const before = await counts();
    const sim = await createAgentTools({ db: me.client, admin, studentId: me.id })
      .runWhatIfSimulationTool({ certIds: [], projects: [{ name: "K8s", skills: ["custom:kubernetes"], tasks: [], github: true, proofTier: 1 }] });
    expect(sim.mode).toBe("application");
    expect(sim.delta).toBeCloseTo(50, 9);
    expect(sim.rankAfter).toBeLessThanOrEqual(sim.rankBefore!);
    expect(await counts()).toEqual(before);
  });

  it("radar : Kubernetes détecté sur les offres récentes ; poids publié seulement à partir de 3 offres", async () => {
    const market = (await loadMarketOffers(me.client, { openOnly: true })).filter((o) => offers.includes(o.id));
    expect(market).toHaveLength(4);
    const r = marketTrends(market);
    const k8s = r.items.find((t) => t.key === "custom:kubernetes")!;
    expect(k8s.status).toBe("Émergent");
    expect(k8s.avgWeight).toBeNull(); // 2 offres seulement : pondération jamais exposée
    expect(r.items.find((t) => t.key === "custom:python")!.avgWeight).not.toBeNull();
  });
});
