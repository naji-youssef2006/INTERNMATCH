/**
 * Critères d'acceptation Phase 3 contre le projet Supabase réel (clé service + étudiant temporaire).
 * LLM simulé (compteur d'appels) mais cache réel (table llm_cache). Ignoré si 0006 ou le catalogue manquent.
 */
import "dotenv/config";
import { signInRetry } from "./helpers/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { registerStudentCertification } from "@/lib/certifications/service";
import { CLASSIFY_CERTIFICATION, classificationInput } from "@/lib/llm/classifyCertification";
import { llmCacheKey } from "@/lib/llm/run";
import { supabaseLlmCache } from "@/lib/llm/supabase-cache";
import type { LlmClient } from "@/lib/llm/client";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const hasEnv = Boolean(URL && ANON && SERVICE);
const admin = hasEnv ? createClient(URL!, SERVICE!, { auth: { persistSession: false } }) : (null as unknown as SupabaseClient);

let ready = false;
let reason = "variables absentes";
if (hasEnv) {
  const col = await admin.from("student_certifications").select("proposal").limit(1);
  const cat = await admin.from("certification_catalog").select("cert_id").ilike("name", "AWS Certified Cloud Practitioner%").limit(1);
  ready = !col.error && Boolean(cat.data?.length);
  reason = col.error ? "migration 0006 non appliquée" : "catalogue non importé (npm run import:certifications)";
  if (!ready) console.warn(`[certifications.db.test] ignoré : ${reason}`);
}

const RUN = randomUUID().slice(0, 8);
const INVENTED = `Certification Inventée XYZ ${RUN}`;
const ISSUER = `ACME Test ${RUN}`;
const cacheKey = llmCacheKey(CLASSIFY_CERTIFICATION, classificationInput(INVENTED, ISSUER, null));

const fakeLlm = (): LlmClient & { calls: number } => {
  const c = {
    name: "fake",
    calls: 0,
    async completeJson() {
      c.calls++;
      return JSON.stringify({ category_id: "cybersecurity", subcategory: "test", level: "associate", exam_type: "proctored_exam", skills: ["Python", "Inconnue ABC"] });
    },
  };
  return c;
};

describe.skipIf(!ready)("Phase 3 : classement et validation des certifications", () => {
  let studentId = "";
  let userDb: SupabaseClient;

  beforeAll(async () => {
    const email = `cert-${RUN}@test.pfematch.invalid`;
    const password = `Cert-${randomUUID()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role: "student" } });
    if (error) throw error;
    studentId = data.user.id;
    await admin.auth.admin.updateUserById(studentId, { app_metadata: { role: "student" } });
    userDb = createClient(URL!, ANON!, { auth: { persistSession: false } });
    const s = await signInRetry(userDb, { email, password });
    if (s.error) throw s.error;
    await admin.from("llm_cache").delete().eq("cache_key", cacheKey);
  });

  afterAll(async () => {
    if (studentId) await admin.auth.admin.deleteUser(studentId);
    await admin.from("certification_issuers").delete().eq("name", ISSUER);
    await admin.from("llm_cache").delete().eq("cache_key", cacheKey);
  });

  const input = (raw_name: string, raw_issuer: string | null = null) => ({
    raw_name, raw_issuer, cert_id: null, obtained_at: null, expires_at: null, verification_url: null, proposed_category_id: null,
  });

  it("« AWS Certified Cloud Practitioner » est classée automatiquement en cloud, niveau fondamental", async () => {
    const llm = fakeLlm();
    const r = await registerStudentCertification({
      userDb, admin, studentId, input: input("AWS Certified Cloud Practitioner"), llm, cache: supabaseLlmCache(admin),
    });
    expect(r.ok && r.status).toBe("validated");
    expect(llm.calls).toBe(0);
    const { data } = await admin
      .from("student_certifications")
      .select("review_status, certification_catalog(category_id, level)")
      .eq("id", (r as { id: string }).id)
      .single();
    const cat = data!.certification_catalog as unknown as { category_id: string; level: string };
    expect(cat.category_id).toBe("cloud");
    expect(cat.level).toBe("fondamental");
  });

  it("une certification inventée passe en pending_review ; deux saisies => un seul appel LLM", async () => {
    const llm = fakeLlm();
    const deps = { userDb, admin, studentId, llm, cache: supabaseLlmCache(admin) };
    const a = await registerStudentCertification({ ...deps, input: input(INVENTED, ISSUER) });
    const b = await registerStudentCertification({ ...deps, input: input(INVENTED.toUpperCase(), ISSUER) });
    expect(a.ok && a.status).toBe("pending_review");
    expect(b.ok && b.status).toBe("pending_review");
    expect(llm.calls).toBe(1);
    const { data: rows } = await admin.from("student_certifications").select("review_status, proposed_category_id").eq("student_id", studentId).eq("review_status", "pending_review");
    expect(rows).toHaveLength(2);
    expect(rows!.every((r) => r.proposed_category_id === "cybersecurity")).toBe(true);
  });

  it("l'étudiant ne peut pas se valider lui-même", async () => {
    const { data } = await admin.from("student_certifications").select("id").eq("student_id", studentId).limit(1).single();
    const { error } = await userDb.from("student_certifications").update({ review_status: "validated", cert_id: null }).eq("id", data!.id);
    expect(error).not.toBeNull();
  });
});
