"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getSessionProfile } from "@/lib/auth";
import { experienceSchema, projectSchema, step1Schema } from "@/lib/profile/schemas";
import { refreshCompleteness, runProjectAnalysis } from "@/lib/profile/server";
import { detectSourceType } from "@/lib/github/url";
import { createAdminClient } from "@/lib/supabase/admin";
import { isVerificationEnabled } from "@/lib/env";
import { certificationInputSchema, registerStudentCertification } from "@/lib/certifications/service";
import { normalizeCertName } from "@/lib/certifications/match";
import { CATEGORY_IDS } from "@/lib/import/mappers";
import { createLlmClient } from "@/lib/llm/client";
import { supabaseLlmCache } from "@/lib/llm/supabase-cache";
import { parseCvText, type CvDraft } from "@/lib/prefill/cv";
import { parseProfileMessage } from "@/lib/prefill/chat";
import { cvDraftFromFill, mergeCvDrafts } from "@/lib/prefill/cv-merge";
import { loadPrefillDictionary } from "@/lib/prefill/dictionary";
import { checkRateLimit } from "@/lib/rate-limit";

export type ActionState = { ok: boolean; message?: string; fieldErrors?: Record<string, string> } | null;

const uuid = z.uuid();

async function student() {
  const profile = await getSessionProfile();
  if (!profile || profile.role !== "student" || !profile.hasConsented) {
    throw new Error("Accès réservé aux étudiants ayant donné leur consentement.");
  }
  return { profile, supabase: await createClient() };
}

function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : undefined;
};
const list = (fd: FormData, k: string) => fd.getAll(k).filter((v): v is string => typeof v === "string" && v !== "");

/* ------------------------------ Étape 1 ------------------------------ */

export async function saveStep1(_: ActionState, fd: FormData): Promise<ActionState> {
  const { profile, supabase } = await student();
  const parsed = step1Schema.safeParse({
    full_name: str(fd, "full_name"),
    email: str(fd, "email")?.trim(),
    phone: str(fd, "phone"),
    city: str(fd, "city"),
    institution_id: str(fd, "institution_id"),
    institution_free_text: str(fd, "institution_free_text"),
    study_level: str(fd, "study_level"),
    field: str(fd, "field"),
    graduation_year: str(fd, "graduation_year"),
    github_username: str(fd, "github_username"),
  });
  if (!parsed.success) return { ok: false, fieldErrors: fieldErrors(parsed.error) };
  const d = parsed.data;

  if (d.institution_id) {
    const { data } = await supabase.from("institutions").select("etablissement_id").eq("etablissement_id", d.institution_id).maybeSingle();
    if (!data) return { ok: false, fieldErrors: { institution_id: "Établissement inconnu" } };
  }

  const p = await supabase
    .from("profiles")
    .update({ full_name: d.full_name, email: d.email, phone: d.phone, city: d.city })
    .eq("id", profile.id);
  if (p.error) return { ok: false, message: "Enregistrement impossible (profil)." };

  // Saisie libre conservée seulement si aucun établissement de la liste n'est choisi : visible par l'admin.
  const s = await supabase
    .from("student_profiles")
    .update({
      institution_id: d.institution_id,
      institution_free_text: d.institution_id ? null : d.institution_free_text,
      study_level: d.study_level,
      field: d.field,
      graduation_year: d.graduation_year,
      github_username: d.github_username,
    })
    .eq("profile_id", profile.id);
  if (s.error) return { ok: false, message: "Enregistrement impossible (études)." };

  await refreshCompleteness(profile.id);
  revalidatePath("/student/profile", "layout");
  return { ok: true, message: "Informations enregistrées." };
}

/* ------------------------------ Étape 3 : projets ------------------------------ */

export async function saveProject(_: ActionState, fd: FormData): Promise<ActionState> {
  const { profile, supabase } = await student();
  const id = str(fd, "id");
  if (id && !uuid.safeParse(id).success) return { ok: false, message: "Projet invalide." };

  const parsed = projectSchema.safeParse({
    name: str(fd, "name"),
    kind: str(fd, "kind") || null,
    description: str(fd, "description"),
    source_url: str(fd, "source_url"),
    is_team_project: fd.get("is_team_project") === "on",
    role_text: str(fd, "role_text"),
    declared_tasks: list(fd, "declared_tasks"),
    declared_skills: list(fd, "declared_skills"),
    demo_url: str(fd, "demo_url"),
    video_url: str(fd, "video_url"),
    architecture: str(fd, "architecture"),
    attestation_ref: str(fd, "attestation_ref"),
  });
  if (!parsed.success) return { ok: false, fieldErrors: fieldErrors(parsed.error) };
  const d = parsed.data;

  // Seuls des identifiants connus sont acceptés (pas de texte libre, profils comparables).
  const [tasks, skills] = await Promise.all([
    d.declared_tasks.length
      ? supabase.from("task_taxonomy").select("task_id").in("task_id", d.declared_tasks)
      : Promise.resolve({ data: [] as { task_id: string }[] }),
    d.declared_skills.length
      ? supabase.from("skills").select("skill_id").in("skill_id", d.declared_skills)
      : Promise.resolve({ data: [] as { skill_id: string }[] }),
  ]);
  const row = {
    name: d.name,
    kind: d.kind ?? null,
    description: d.description,
    source_url: d.source_url,
    source_type: detectSourceType(d.source_url),
    is_team_project: d.is_team_project,
    role_text: d.role_text,
    declared_tasks: (tasks.data ?? []).map((t) => t.task_id),
    declared_skills: (skills.data ?? []).map((s) => s.skill_id),
    demo_url: d.demo_url,
    video_url: d.video_url,
    architecture: d.architecture,
    attestation_ref: d.attestation_ref,
  };

  let projectId = id;
  let urlChanged = true;
  if (id) {
    const { data: before } = await supabase.from("student_projects").select("source_url").eq("id", id).maybeSingle();
    if (!before) return { ok: false, message: "Projet introuvable." };
    urlChanged = before.source_url !== d.source_url;
    const { error } = await supabase.from("student_projects").update(row).eq("id", id);
    if (error) return { ok: false, message: "Enregistrement impossible." };
  } else {
    const { data, error } = await supabase
      .from("student_projects")
      .insert({ ...row, student_id: profile.id })
      .select("id")
      .single();
    if (error || !data) return { ok: false, message: "Enregistrement impossible." };
    projectId = data.id;
  }

  let message = "Projet enregistré.";
  if (projectId && urlChanged) {
    const res = await runProjectAnalysis(projectId, profile.id, true);
    if (!res.ok) message += ` ${res.error}`;
    else if (res.status === "ok") message += ` Dépôt analysé : ${res.detected} compétence(s) prouvée(s).`;
    else if (res.status === "unreachable") message += " Dépôt inaccessible : le projet reste enregistré.";
    else if (res.status === "private") message += " Dépôt privé : seuls les dépôts publics sont analysés.";
  }
  await refreshCompleteness(profile.id);
  revalidatePath("/student/profile", "layout");
  return { ok: true, message };
}

export async function deleteProject(fd: FormData) {
  const { profile, supabase } = await student();
  const id = uuid.safeParse(str(fd, "id"));
  if (!id.success) return;
  await supabase.from("student_projects").delete().eq("id", id.data);
  await refreshCompleteness(profile.id);
  revalidatePath("/student/profile", "layout");
}

export async function analyzeProject(_: ActionState, fd: FormData): Promise<ActionState> {
  const { profile } = await student();
  const id = uuid.safeParse(str(fd, "id"));
  if (!id.success) return { ok: false, message: "Projet invalide." };
  const res = await runProjectAnalysis(id.data, profile.id, fd.get("force") === "1");
  revalidatePath("/student/profile", "layout");
  if (!res.ok) return { ok: false, message: res.error };
  const labels: Record<string, string> = {
    ok: `Analyse terminée : ${res.detected} compétence(s) prouvée(s)${res.cached ? " (résultat de moins de 24 h)" : ""}.`,
    unreachable: "Dépôt inaccessible (introuvable, privé ou limite GitHub). Le projet reste enregistré.",
    private: "Dépôt privé : seuls les dépôts publics sont analysés.",
    unchecked: "Lien non GitHub : analyse automatique non disponible.",
  };
  return { ok: res.status === "ok", message: labels[res.status] ?? res.status };
}

/* ------------------------------ Étape 4 : expériences ------------------------------ */

export async function saveExperience(_: ActionState, fd: FormData): Promise<ActionState> {
  const { profile, supabase } = await student();
  const id = str(fd, "id");
  if (id && !uuid.safeParse(id).success) return { ok: false, message: "Expérience invalide." };

  const parsed = experienceSchema.safeParse({
    company_name: str(fd, "company_name"),
    sector: str(fd, "sector"),
    position: str(fd, "position"),
    position_type: str(fd, "position_type") || null,
    start_date: str(fd, "start_date") || null,
    end_date: str(fd, "end_date") || null,
    missions: list(fd, "missions"),
  });
  if (!parsed.success) return { ok: false, fieldErrors: fieldErrors(parsed.error) };
  const d = parsed.data;

  const [missions, company] = await Promise.all([
    d.missions.length
      ? supabase.from("mission_taxonomy").select("mission_id").in("mission_id", d.missions)
      : Promise.resolve({ data: [] as { mission_id: string }[] }),
    supabase.from("companies").select("id").ilike("name", d.company_name.replace(/[%_\\]/g, "\\$&")).limit(1).maybeSingle(),
  ]);
  const row = {
    company_name: d.company_name,
    company_id: company.data?.id ?? null,
    sector: d.sector,
    position: d.position,
    position_type: d.position_type,
    start_date: d.start_date,
    end_date: d.end_date,
    missions: (missions.data ?? []).map((m) => m.mission_id),
  };

  const { error } = id
    ? await supabase.from("student_experiences").update(row).eq("id", id)
    : await supabase.from("student_experiences").insert({ ...row, student_id: profile.id });
  if (error) return { ok: false, message: "Enregistrement impossible." };

  await refreshCompleteness(profile.id);
  revalidatePath("/student/profile", "layout");
  return { ok: true, message: "Expérience enregistrée." };
}

export async function deleteExperience(fd: FormData) {
  const { profile, supabase } = await student();
  const id = uuid.safeParse(str(fd, "id"));
  if (!id.success) return;
  await supabase.from("student_experiences").delete().eq("id", id.data);
  await refreshCompleteness(profile.id);
  revalidatePath("/student/profile", "layout");
}

/* ------------------------------ Étape 2 : certifications ------------------------------ */

export async function saveCertification(_: ActionState, fd: FormData): Promise<ActionState> {
  const { profile, supabase } = await student();
  const parsed = certificationInputSchema(isVerificationEnabled()).safeParse({
    raw_name: str(fd, "raw_name") ?? "",
    raw_issuer: str(fd, "raw_issuer")?.trim() || null,
    cert_id: str(fd, "cert_id") || null,
    obtained_at: str(fd, "obtained_at") || null,
    expires_at: str(fd, "expires_at") || null,
    verification_url: str(fd, "verification_url")?.trim() || null,
    proposed_category_id: str(fd, "proposed_category_id") || null,
  });
  if (!parsed.success) return { ok: false, fieldErrors: fieldErrors(parsed.error) };

  const admin = createAdminClient();
  const res = await registerStudentCertification({
    userDb: supabase, admin, studentId: profile.id, input: parsed.data,
    llm: createLlmClient(), cache: supabaseLlmCache(admin),
  });
  if (!res.ok) return { ok: false, message: res.error };
  await refreshCompleteness(profile.id);
  revalidatePath("/student/profile", "layout");
  return {
    ok: true,
    message:
      res.status === "validated"
        ? "Certification reconnue et classée automatiquement."
        : "Certification inconnue du catalogue : catégorie proposée, en attente de validation (compte au niveau 3 d'ici là).",
  };
}

export async function deleteCertification(fd: FormData) {
  const { profile, supabase } = await student();
  const id = uuid.safeParse(str(fd, "id"));
  if (!id.success) return;
  await supabase.from("student_certifications").delete().eq("id", id.data);
  await refreshCompleteness(profile.id);
  revalidatePath("/student/profile", "layout");
}

/** Le candidat confirme ou corrige la catégorie proposée d'une certification en attente. */
export async function confirmCertificationCategory(fd: FormData) {
  const { supabase } = await student();
  const id = uuid.safeParse(str(fd, "id"));
  const cat = z.enum(CATEGORY_IDS).safeParse(str(fd, "proposed_category_id"));
  if (!id.success || !cat.success) return;
  await supabase
    .from("student_certifications")
    .update({ proposed_category_id: cat.data })
    .eq("id", id.data)
    .eq("review_status", "pending_review");
  revalidatePath("/student/profile", "layout");
}

export type CertSuggestion = { cert_id: string; name: string; issuer: string; category_id: string; level: string | null };

/** Autocomplétion sur le catalogue (nom, code, alias). Les certifications retirées n'apparaissent que sur recherche exacte. */
export async function searchCertifications(q: string): Promise<CertSuggestion[]> {
  const { supabase } = await student();
  const parsed = query.safeParse(q);
  if (!parsed.success) return [];
  const pattern = like(parsed.data);
  const cols = "cert_id, name, code, status, category_id, level, certification_issuers(name)";
  const [byName, byCode, byAlias] = await Promise.all([
    supabase.from("certification_catalog").select(cols).eq("review_status", "validated").ilike("name", pattern).limit(15),
    supabase.from("certification_catalog").select(cols).eq("review_status", "validated").ilike("code", pattern).limit(5),
    supabase.from("certification_aliases").select(`cert_id, certification_catalog!inner(${cols})`).ilike("alias", pattern).limit(10),
  ]);
  type Row = { cert_id: string; name: string; code: string | null; status: string; category_id: string; level: string | null; certification_issuers: { name: string } | null };
  const rows: Row[] = [
    ...((byName.data ?? []) as unknown as Row[]),
    ...((byCode.data ?? []) as unknown as Row[]),
    ...((byAlias.data ?? []) as unknown as { certification_catalog: Row }[]).map((a) => a.certification_catalog),
  ];
  const exact = normalizeCertName(parsed.data);
  const out = new Map<string, CertSuggestion>();
  for (const r of rows) {
    if (!r || out.has(r.cert_id)) continue;
    const isExact = normalizeCertName(r.name) === exact || (r.code && normalizeCertName(r.code) === exact);
    if (r.status === "retire" && !isExact) continue;
    out.set(r.cert_id, {
      cert_id: r.cert_id, name: r.name, issuer: r.certification_issuers?.name ?? "", category_id: r.category_id, level: r.level,
    });
  }
  return [...out.values()].slice(0, 10);
}

/* ------------------------------ Phase 9 : pré-remplissage (CV PDF ou note vocale) ------------------------------ */

const CV_MAX_BYTES = 5 * 1024 * 1024;

/** Extrait un brouillon de profil. Lecture seule : rien n'est enregistré, aucune preuve n'est attribuée. */
export async function extractCvDraftAction(fd: FormData): Promise<{ ok: true; draft: CvDraft } | { ok: false; error: string }> {
  const { profile, supabase } = await student();
  if (!checkRateLimit(`cv:${profile.id}`, 30, 60 * 60 * 1000)) return { ok: false, error: "Trop d'analyses, réessayez plus tard." };
  let text = typeof fd.get("text") === "string" ? (fd.get("text") as string) : "";
  const file = fd.get("file");
  if (file instanceof File && file.size > 0) {
    if (file.size > CV_MAX_BYTES) return { ok: false, error: "PDF trop volumineux (5 Mo maximum)." };
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") return { ok: false, error: "Le fichier doit être un PDF." };
    try {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(bytes);
      const { text: pages } = await extractText(pdf, { mergePages: true });
      text = `${pages}\n${text}`;
    } catch {
      return { ok: false, error: "Lecture du PDF impossible (PDF scanné ou protégé ?)." };
    }
  }
  // Complément court accepté (« j'ai aussi l'AZ-900 ») : il est fusionné côté client au brouillon existant.
  if (text.trim().length < 6) return { ok: false, error: "Ajoute un CV PDF ou quelques mots (6 caractères minimum)." };
  try {
    const dict = await loadPrefillDictionary(supabase);
    const fromCv = parseCvText(text, dict);
    // Phrases de conversation (« j'ai développé une appli avec React », « j'ai aussi une certif ... ») : extracteur dédié.
    const fill = parseProfileMessage(text, dict);
    return { ok: true, draft: fill ? mergeCvDrafts(fromCv, cvDraftFromFill(fill)) : fromCv };
  } catch {
    return { ok: false, error: "Analyse impossible." };
  }
}

/* ------------------------------ Autocomplétion ------------------------------ */

const query = z.string().trim().min(1).max(60);
const like = (q: string) => `%${q.replace(/[%_\\,()]/g, " ")}%`;

/** Compétences par nom ou alias (dictionnaire + alias, jamais de similarité de texte). */
export async function searchSkills(q: string): Promise<{ skill_id: string; label: string }[]> {
  const { supabase } = await student();
  const parsed = query.safeParse(q);
  if (!parsed.success) return [];
  const pattern = like(parsed.data);
  const [byLabel, byAlias] = await Promise.all([
    supabase.from("skills").select("skill_id, label").eq("review_status", "validated").ilike("label", pattern).limit(10),
    supabase.from("skill_aliases").select("skill_id, skills!inner(label, review_status)").ilike("alias", pattern).limit(10),
  ]);
  const out = new Map<string, string>();
  for (const s of byLabel.data ?? []) out.set(s.skill_id, s.label);
  for (const a of (byAlias.data ?? []) as unknown as { skill_id: string; skills: { label: string; review_status: string } }[]) {
    if (a.skills?.review_status === "validated" && !out.has(a.skill_id)) out.set(a.skill_id, a.skills.label);
  }
  return [...out].slice(0, 10).map(([skill_id, label]) => ({ skill_id, label }));
}

export async function searchCompanies(q: string): Promise<string[]> {
  const { supabase } = await student();
  const parsed = query.safeParse(q);
  if (!parsed.success) return [];
  const { data } = await supabase.from("companies").select("name").ilike("name", like(parsed.data)).order("name").limit(10);
  return [...new Set((data ?? []).map((c) => c.name))];
}
