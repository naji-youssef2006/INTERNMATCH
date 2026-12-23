/** Phase 11 contre Supabase : récupération profil/entreprise, date limite, score immédiat, dossier, sélection, journal email. */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { computeAndStoreScore } from "@/lib/scoring/load";
import { loadCandidateDossier, loadRankedCandidates } from "@/lib/company/candidates";
import { ensureCompanyFor, ensureProfile, selectTopN } from "@/lib/company/ensure";
import { renderTemplate, sendEmail } from "@/lib/email";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);
let has0010 = false;
if (hasEnv) {
  has0010 = !(await admin.from("email_outbox").select("id").limit(1)).error;
  if (!has0010) console.warn("[phase11.db.test] migration 0010 non appliquée : tests date limite / journal email ignorés");
}
const RUN = randomUUID().slice(0, 8);
const users: string[] = [];
async function user(role: "student" | "company") {
  const email = `p11-${role}-${RUN}-${randomUUID().slice(0, 6)}@test.pfematch.invalid`;
  const password = `P11-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role } });
  if (error) throw error;
  users.push(data.user.id);
  await admin.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  const client = createClient(URL!, ANON!, { auth: { persistSession: false } });
  await signInRetry(client, { email, password });
  return { id: data.user.id, email, client };
}

describe.skipIf(!hasEnv)("Phase 11 de bout en bout", () => {
  let rh: Awaited<ReturnType<typeof user>>;
  let s1: Awaited<ReturnType<typeof user>>;
  let s2: Awaited<ReturnType<typeof user>>;
  let outsider: Awaited<ReturnType<typeof user>>;
  let companyId = "";
  const offers: Record<string, string> = {};

  beforeAll(async () => {
    [rh, s1, s2, outsider] = await Promise.all([user("company"), user("student"), user("student"), user("student")]);
    companyId = await ensureCompanyFor(admin, { id: rh.id, email: rh.email, full_name: "RH" });
    const mk = async (key: string, extra: Record<string, unknown>) => {
      const { data, error } = await rh.client.from("pfe_offers").insert({ company_id: companyId, created_by: rh.id, slug: `p11-${key}-${RUN}`, title: `PFE ${key}` }).select("id").single();
      if (error) throw error;
      offers[key] = data.id;
      await rh.client.from("offer_project_rules").insert({ offer_id: data.id, criterion: "required_tool", skill_id: "custom:python", points: 3 });
      await rh.client.from("offer_experience_rules").insert({ offer_id: data.id, criterion: "mission", value: "develop_code", points: 2 });
      await rh.client.from("offer_weights").insert({ offer_id: data.id, w_projects: 70, w_certifications: 0, w_experiences: 30 });
      await rh.client.from("pfe_offers").update({ status: "published", ...extra }).eq("id", data.id);
    };
    await mk("open", has0010 ? { deadline_at: new Date(Date.now() + 86_400_000).toISOString() } : {});
    if (has0010) await mk("closed", { deadline_at: new Date(Date.now() - 3_600_000).toISOString() });
    const { data: p } = await s1.client.from("student_projects").insert({ student_id: s1.id, name: "API Python", source_url: "https://github.com/x/api", declared_tasks: ["develop_code"] }).select("id").single();
    await admin.from("project_evidence").insert({ project_id: p!.id, skill_id: "custom:python", signal_type: "language", signal_detail: "langage Python" });
    await s1.client.from("student_experiences").insert({ student_id: s1.id, company_name: "OCP", position: "Stagiaire", position_type: "stage", missions: ["develop_code"] });
  });

  afterAll(async () => {
    for (const id of Object.values(offers)) await admin.from("pfe_offers").delete().eq("id", id);
    if (companyId) await admin.from("companies").delete().eq("id", companyId);
    for (const id of users) await admin.auth.admin.deleteUser(id);
  });

  it("recruteur sans entreprise : fiche créée une seule fois, non vérifiée", async () => {
    expect(await ensureCompanyFor(admin, { id: rh.id, email: rh.email })).toBe(companyId);
    const { data } = await admin.from("companies").select("verified_by_admin, claimed_by").eq("id", companyId).single();
    expect(data).toMatchObject({ verified_by_admin: false, claimed_by: rh.id });
  });

  it("deux recruteurs du même domaine : deux fiches distinctes, jamais de rattachement automatique", async () => {
    const twin = await user("company");
    const twinCompany = await ensureCompanyFor(admin, { id: twin.id, email: twin.email });
    expect(twinCompany).not.toBe(companyId);
    expect((await admin.from("company_members").select("company_id").eq("profile_id", twin.id)).data).toEqual([{ company_id: twinCompany }]);
    await admin.from("companies").delete().eq("id", twinCompany);
  });

  it("profil manquant recréé avec le rôle attribué par le serveur", async () => {
    const tmp = await user("student");
    await admin.from("profiles").delete().eq("id", tmp.id);
    const { data } = await admin.auth.admin.getUserById(tmp.id);
    await ensureProfile(admin, data.user!);
    expect((await admin.from("profiles").select("role").eq("id", tmp.id).single()).data?.role).toBe("student");
    expect((await admin.from("student_profiles").select("profile_id").eq("profile_id", tmp.id)).data).toHaveLength(1);
  });

  it.skipIf(!has0010)("après la date limite, la RLS bloque toute nouvelle candidature", async () => {
    const { error } = await s1.client.from("applications").insert({ offer_id: offers.closed, student_id: s1.id });
    expect(error).not.toBeNull();
  });

  it("chaque candidature est notée immédiatement ; rang, percentile, décomposition et indice de preuve à jour", async () => {
    for (const s of [s1, s2]) {
      const { data: a, error } = await s.client.from("applications").insert({ offer_id: offers.open, student_id: s.id }).select("id").single();
      expect(error).toBeNull();
      await computeAndStoreScore(admin, a!.id);
    }
    const rows = await loadRankedCandidates(rh.client, offers.open);
    expect(rows.map((r) => r.studentId)).toEqual([s1.id, s2.id]);
    const top = rows[0];
    expect(top.score!.total).toBe(100);
    expect(top.trustScore).toBeGreaterThan(0);
    expect(top.points?.projects).toEqual({ obtained: 3, max: 3 });
    expect(top.strategy?.profile_mode).toBe("standard");
    expect(rows[1].score!.total).toBe(0);
  });

  it("dossier complet visible par le RH de l'offre, invisible pour un autre étudiant", async () => {
    const d = await loadCandidateDossier(rh.client, s1.id);
    expect(d.projects).toHaveLength(1);
    expect((d.projects[0].project_evidence as unknown[]).length).toBe(1);
    expect(d.experiences[0]).toMatchObject({ company_name: "OCP" });
    expect(d.labels["develop_code"]).toBeTruthy();
    const other = await loadCandidateDossier(outsider.client, s1.id);
    expect(other.projects).toEqual([]);
    expect(other.profile).toBeNull();
  });

  it("sélection libre des N premiers, décision humaine enregistrée", async () => {
    const chosen = selectTopN(await loadRankedCandidates(rh.client, offers.open), 1);
    expect((await rh.client.from("applications").update({ status: "accepted" }).in("id", chosen.map((c) => c.applicationId))).error).toBeNull();
    await rh.client.from("human_decisions").insert(chosen.map((c) => ({ application_id: c.applicationId, decided_by: rh.id, decision: "accepted", reason: "Sélection des 1 premiers" })));
    const rows = await loadRankedCandidates(rh.client, offers.open);
    expect(rows.filter((r) => r.status === "accepted").map((r) => r.studentId)).toEqual([s1.id]);
  });

  it.skipIf(!has0010)("email : enregistré dans le journal, lisible par le RH seulement", async () => {
    const app = (await loadRankedCandidates(rh.client, offers.open)).find((r) => r.status === "accepted")!;
    const res = await sendEmail({ to: "s1@exemple.ma", subject: "Retenu", text: renderTemplate("Bonjour {{prenom}}", { prenom: "Salma" }) }, {});
    expect(res.status).toBe("logged");
    const { error } = await admin.from("email_outbox").insert({ offer_id: offers.open, application_id: app.applicationId, to_email: "s1@exemple.ma", subject: "Retenu", body: "Bonjour Salma", status: res.status, provider: res.provider, created_by: rh.id });
    expect(error).toBeNull();
    expect((await rh.client.from("email_outbox").select("body").eq("offer_id", offers.open)).data?.[0]?.body).toBe("Bonjour Salma");
    expect((await outsider.client.from("email_outbox").select("id").eq("offer_id", offers.open)).data ?? []).toEqual([]);
    expect((await rh.client.from("email_outbox").insert({ offer_id: offers.open, to_email: "x@y.z", subject: "s", body: "b", status: "sent", provider: "resend" })).error).not.toBeNull();
  });
});
