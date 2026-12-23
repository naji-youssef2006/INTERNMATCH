/** Phase 14 contre Supabase : conversation multi-tours ciblée par poste, assistant RH agrégé, lecture seule et isolation RLS. */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { computeAndStoreScore } from "@/lib/scoring/load";
import { createAgentTools } from "@/lib/agent/tools";
import { createCompanyTools } from "@/lib/agent/company";
import { runConversation, type ChatMessage } from "@/lib/agent/conversation";
const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);
const RUN = randomUUID().slice(0, 8);
const users: string[] = [];
async function user(role: "student" | "company") {
  const email = `p14-${role}-${RUN}-${randomUUID().slice(0, 6)}@test.pfematch.invalid`;
  const password = `P14-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  if (error) throw error;
  users.push(data.user.id);
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const client = createClient(URL!, ANON!, { auth: { persistSession: false } });
  await signInRetry(client, { email, password });
  return { id: data.user.id, email, client };
}
const simHref = (_h: unknown, appId: string | null) => (appId ? `/student/applications/${appId}#whatif` : null);
describe.skipIf(!hasEnv)("Phase 14 : assistant conversationnel de bout en bout", () => {
  let me: Awaited<ReturnType<typeof user>>;
  let other: Awaited<ReturnType<typeof user>>;
  let rh: Awaited<ReturnType<typeof user>>;
  let companyId = "";
  const offers: string[] = [];
  const SECRET = `ProjetSecret14-${RUN}`;
  beforeAll(async () => {
    [rh, me, other] = await Promise.all([user("company"), user("student"), user("student")]);
    const { data: c } = await admin.from("companies").insert({ name: `P14 ${RUN}`, source: `test_${RUN}` }).select("id").single();
    companyId = c!.id;
    await admin.from("company_members").insert({ company_id: companyId, profile_id: rh.id });
    const defs = [
      { title: `Data Engineer PFE ${RUN}`, domain: "data", tool: "custom:python" },
      { title: `Développeur Web PFE ${RUN}`, domain: "software_development", tool: "custom:react" },
    ];
    for (const [i, d] of defs.entries()) {
      const { data: o } = await rh.client.from("pfe_offers").insert({ company_id: companyId, created_by: rh.id, slug: `p14-${i}-${RUN}`, title: d.title, domain_category_id: d.domain }).select("id").single();
      offers.push(o!.id);
      await rh.client.from("offer_project_rules").insert({ offer_id: o!.id, criterion: "required_tool", skill_id: d.tool, points: 3 });
      await rh.client.from("offer_weights").insert({ offer_id: o!.id, w_projects: 100, w_certifications: 0, w_experiences: 0 });
      await rh.client.from("pfe_offers").update({ status: "published" }).eq("id", o!.id);
    }
    await me.client.from("student_projects").insert({ student_id: me.id, name: "Pipeline Python" });
    await other.client.from("student_projects").insert({ student_id: other.id, name: SECRET, declared_skills: ["custom:python"] });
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
    admin.from("pfe_offers").select("*", { count: "exact", head: true }).eq("company_id", companyId),
    admin.from("audit_log").select("*", { count: "exact", head: true }).in("actor_id", [me.id, rh.id]),
  ]).then((rs) => rs.map((r) => r.count));
  const noLeak = (json: string) => {
    expect(json).not.toContain(other.id);
    expect(json).not.toContain(other.email);
    expect(json).not.toContain(SECRET);
  };
  it("étudiant : hi → Data Engineer → poste détecté, recos filtrées, aucune écriture ni fuite", async () => {
    const before = await counts();
    const makeTools = (role: Parameters<typeof createAgentTools>[0]["role"]) => createAgentTools({ db: me.client, admin, studentId: me.id, role });
    const history: ChatMessage[] = [];
    const r1 = await runConversation({ message: "hi", history, targetRole: null, audience: "student" }, { makeTools, simHref });
    expect(r1.lang).toBe("en");
    history.push({ role: "user", content: "hi" }, { role: "assistant", content: r1.answer.summary });
    const r2 = await runConversation({ message: "Data Engineer", history, targetRole: null, audience: "student" }, { makeTools, simHref });
    expect(r2.targetRole).toBe("data_ai");
    expect(r2.roleChanged).toBe(true);
    expect(r2.lang).toBe("en");
    const json = JSON.stringify(r2);
    expect(json).toContain(`Data Engineer PFE ${RUN}`);
    expect(json).not.toContain(`Développeur Web PFE ${RUN}`);
    noLeak(json);
    expect(json).not.toContain(me.email);
    expect(await counts()).toEqual(before);
  });
  it("RH : statistiques agrégées de ses offres uniquement, sans identité de candidat", async () => {
    const before = await counts();
    const companyTools = createCompanyTools({ db: rh.client, companyId });
    const r = await runConversation({ message: "comment vont mes offres ?", history: [], targetRole: null, audience: "company" }, { companyTools, simHref });
    const json = JSON.stringify(r);
    noLeak(json);
    expect(json).not.toContain(me.id);
    expect(json).not.toContain(me.email);
    expect(json).not.toContain("Pipeline Python");
    expect(await counts()).toEqual(before);
  });
  it("RLS : un étudiant ne peut pas lire les offres d'une entreprise via les outils RH", async () => {
    const offersSeen = await createCompanyTools({ db: other.client, companyId }).getMyOffersTool();
    const drafts = offersSeen.filter((o) => !offers.includes(o.id));
    expect(drafts).toEqual([]);
    expect(JSON.stringify(offersSeen)).not.toContain(rh.email);
  });
});
