/**
 * Logique métier des certifications (phase 3), indépendante de Next.js : testable avec de vrais clients Supabase.
 * - userDb : client de l'étudiant (RLS) pour la saisie ;
 * - admin  : client service pour les champs calculés (classement, statut de revue).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { CATEGORY_IDS } from "../import/mappers";
import type { LlmClient } from "../llm/client";
import type { LlmCacheStore } from "../llm/run";
import { classifyCertification, type CertificationClassification } from "../llm/classifyCertification";
import { buildCertIndex, matchCertification, normalizeCertName, type CatalogKeyRow } from "./match";

const optDate = z.iso.date().nullable();

export function certificationInputSchema(verificationEnabled: boolean) {
  return z
    .object({
      raw_name: z.string().trim().min(2, "Nom du certificat obligatoire").max(200),
      raw_issuer: z.string().trim().max(120).nullable(),
      cert_id: z.string().trim().max(120).nullable(),
      obtained_at: optDate,
      expires_at: optDate,
      verification_url: z
        .string()
        .trim()
        .max(500)
        .nullable()
        .refine((v) => {
          if (!v) return true;
          try {
            return new URL(v).protocol === "https:";
          } catch {
            return /^[A-Za-z0-9._:-]{4,120}$/.test(v); // identifiant unique de badge
          }
        }, "Lien https ou identifiant de badge invalide"),
      proposed_category_id: z.enum(CATEGORY_IDS).nullable(),
    })
    .refine((d) => !d.obtained_at || !d.expires_at || d.obtained_at <= d.expires_at, {
      message: "La date d'expiration doit suivre la date d'obtention",
      path: ["expires_at"],
    })
    .refine((d) => !verificationEnabled || Boolean(d.verification_url), {
      message: "Lien du badge ou identifiant requis",
      path: ["verification_url"],
    });
}
export type CertificationInput = z.infer<ReturnType<typeof certificationInputSchema>>;

/* ------------------------------ Catalogue ------------------------------ */

async function fetchAll<T>(db: SupabaseClient, table: string, columns: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select(columns).range(from, from + 999);
    if (error) throw new Error(`${table} : ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) return out;
  }
}

export async function loadCertIndex(db: SupabaseClient): Promise<Map<string, string>> {
  const [certs, aliases] = await Promise.all([
    fetchAll<{ cert_id: string; name: string; code: string | null }>(db, "certification_catalog", "cert_id, name, code"),
    fetchAll<{ cert_id: string; alias: string }>(db, "certification_aliases", "cert_id, alias"),
  ]);
  const byCert = new Map<string, string[]>();
  for (const a of aliases) byCert.set(a.cert_id, [...(byCert.get(a.cert_id) ?? []), a.alias]);
  const rows: CatalogKeyRow[] = certs.map((c) => ({ ...c, aliases: byCert.get(c.cert_id) ?? [] }));
  return buildCertIndex(rows);
}

/* ------------------------------ Saisie étudiant ------------------------------ */

export type RegisterResult =
  | { ok: true; id: string; status: "validated"; certId: string }
  | { ok: true; id: string; status: "pending_review"; proposal: CertificationClassification | null; llmCalls: number }
  | { ok: false; error: string };

export async function registerStudentCertification(deps: {
  userDb: SupabaseClient; admin: SupabaseClient; studentId: string; input: CertificationInput;
  llm: LlmClient | null; cache: LlmCacheStore;
}): Promise<RegisterResult> {
  const { userDb, admin, studentId, input } = deps;

  // 1. Saisie sous l'identité de l'étudiant (RLS : student_id = auth.uid()).
  const { data: row, error } = await userDb
    .from("student_certifications")
    .insert({
      student_id: studentId,
      raw_name: input.raw_name,
      raw_issuer: input.raw_issuer,
      obtained_at: input.obtained_at,
      expires_at: input.expires_at,
      verification_url: input.verification_url,
      proposed_category_id: input.proposed_category_id,
    })
    .select("id")
    .single();
  if (error || !row) return { ok: false, error: "Enregistrement impossible." };

  // 2. Certification connue : classement immédiat (catégorie, niveau, compétences via le catalogue).
  let certId: string | null = null;
  if (input.cert_id) {
    const { data } = await admin.from("certification_catalog").select("cert_id").eq("cert_id", input.cert_id).maybeSingle();
    certId = data?.cert_id ?? null;
  }
  certId ??= matchCertification(input.raw_name, await loadCertIndex(admin));
  const normalized = normalizeCertName(input.raw_name);

  if (certId) {
    const { data: cert } = await admin
      .from("certification_catalog")
      .select("cert_id, certification_issuers(name)")
      .eq("cert_id", certId)
      .single();
    const issuerName = (cert as unknown as { certification_issuers: { name: string } | null })?.certification_issuers?.name;
    await admin
      .from("student_certifications")
      .update({
        cert_id: certId, review_status: "validated", normalized_name: normalized, proposed_category_id: null,
        proposal: null, raw_issuer: input.raw_issuer ?? issuerName ?? null,
      })
      .eq("id", row.id);
    return { ok: true, id: row.id, status: "validated", certId };
  }

  // 3. Inconnue : proposition du LLM (nom + émetteur, aucune donnée personnelle), puis file admin.
  const llm = await classifyCertification({ name: input.raw_name, issuer: input.raw_issuer }, { client: deps.llm, cache: deps.cache });
  const proposal = llm.output;
  await admin
    .from("student_certifications")
    .update({
      review_status: "pending_review",
      normalized_name: normalized,
      proposed_category_id: input.proposed_category_id ?? proposal?.category_id ?? null,
      proposal: proposal
        ? { source: "llm", model: deps.llm?.name ?? null, from_cache: llm.fromCache, output: proposal }
        : { source: "none", reason: "reason" in llm ? llm.reason : null, output: null },
    })
    .eq("id", row.id);
  return { ok: true, id: row.id, status: "pending_review", proposal, llmCalls: llm.calls };
}
