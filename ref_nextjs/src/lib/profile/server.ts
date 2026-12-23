import "server-only";

import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSessionProfile, type SessionProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { computeCompleteness } from "./completeness";
import { analyzeRepository, isCacheFresh } from "@/lib/github/analyze";
import type { EvidenceRule } from "@/lib/github/detect";
import { createGitHubApi } from "@/lib/github/octokit";
import { parseGitHubUrl } from "@/lib/github/url";
import { checkRateLimit, GITHUB_ANALYSIS_LIMIT } from "@/lib/rate-limit";

/** Étudiant connecté ayant donné son consentement ; sinon redirection. */
export async function requireStudent(nextPath: string): Promise<{ profile: SessionProfile; supabase: SupabaseClient }> {
  const profile = await getSessionProfile();
  if (!profile) redirect(`/login?next=${encodeURIComponent(nextPath)}`);
  if (profile.role !== "student") redirect("/company/offers"); // recruteur : aucun écran candidat
  if (!profile.hasConsented) redirect(`/consent?next=${encodeURIComponent(nextPath)}`);
  return { profile, supabase: await createClient() };
}

export type ProjectRow = {
  id: string; name: string; kind: string | null; description: string | null; role_text: string | null;
  is_team_project: boolean | null; source_url: string | null; source_type: string | null;
  repo_status: string | null; repo_meta: Record<string, unknown> | null; declared_skills: string[] | null;
  declared_tasks: string[] | null; last_analyzed_at: string | null; created_at: string;
  demo_url?: string | null; video_url?: string | null; architecture?: string | null; attestation_ref?: string | null;
  project_evidence: { skill_id: string; signal_type: string; signal_detail: string | null; strength: number }[];
};

export type ExperienceRow = {
  id: string; company_name: string; company_id: string | null; sector: string | null; position: string | null;
  position_type: string | null; start_date: string | null; end_date: string | null; missions: string[] | null;
};

export async function loadStudentData(supabase: SupabaseClient, userId: string) {
  const [profile, student, projects, certs, experiences] = await Promise.all([
    supabase.from("profiles").select("full_name, email, phone, city").eq("id", userId).single(),
    supabase.from("student_profiles").select("*").eq("profile_id", userId).maybeSingle(),
    supabase
      .from("student_projects")
      .select("*, project_evidence(skill_id, signal_type, signal_detail, strength)")
      .eq("student_id", userId)
      .order("created_at"),
    supabase
      .from("student_certifications")
      .select(
        "id, raw_name, raw_issuer, obtained_at, expires_at, verification_url, verification_status, review_status, proposed_category_id, proposal, created_at, certification_catalog(cert_id, name, category_id, subcategory, level, default_tier, certification_issuers(name))",
        { count: "exact" },
      )
      .eq("student_id", userId)
      .order("created_at"),
    supabase.from("student_experiences").select("*").eq("student_id", userId).order("start_date", { ascending: false }),
  ]);
  return {
    profile: profile.data as { full_name: string; email: string; phone: string | null; city: string | null } | null,
    student: student.data as Record<string, unknown> | null,
    projects: (projects.data ?? []) as ProjectRow[],
    certificationsCount: certs.count ?? 0,
    certifications: (certs.data ?? []) as unknown as CertificationRow[],
    experiences: (experiences.data ?? []) as ExperienceRow[],
  };
}

export type CertificationRow = {
  id: string; raw_name: string; raw_issuer: string | null; obtained_at: string | null; expires_at: string | null;
  verification_url: string | null; verification_status: string; review_status: "validated" | "pending_review";
  proposed_category_id: string | null; proposal: { source?: string; output?: { category_id?: string } | null } | null;
  created_at: string;
  certification_catalog: {
    cert_id: string; name: string; category_id: string; subcategory: string | null; level: string | null;
    default_tier: number; certification_issuers: { name: string } | null;
  } | null;
};

/** Recalcule et enregistre la complétude (colonne non modifiable par l'étudiant). */
export async function refreshCompleteness(userId: string): Promise<number> {
  const admin = createAdminClient();
  const data = await loadStudentData(admin, userId);
  const value = computeCompleteness({
    ...(data.profile ?? {}),
    institution_id: (data.student?.institution_id as string | null) ?? null,
    institution_free_text: (data.student?.institution_free_text as string | null) ?? null,
    study_level: (data.student?.study_level as string | null) ?? null,
    projects: data.projects,
    certificationsCount: data.certificationsCount,
    experiencesCount: data.experiences.length,
  });
  await admin.from("student_profiles").update({ completeness: value }).eq("profile_id", userId);
  return value;
}

export async function loadEvidenceRules(db: SupabaseClient): Promise<EvidenceRule[]> {
  const { data, error } = await db.from("skill_evidence_rules").select("skill_id, signal_type, pattern, strength");
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({ ...r, strength: Number(r.strength) })) as EvidenceRule[];
}

export type AnalysisOutcome =
  | { ok: true; status: string; cached: boolean; detected: number }
  | { ok: false; error: string };

/**
 * Analyse le dépôt d'un projet et enregistre repo_meta / repo_status / project_evidence.
 * Écriture avec la clé service (champs non modifiables par l'étudiant), après vérification du propriétaire.
 */
export async function runProjectAnalysis(projectId: string, userId: string, force = false): Promise<AnalysisOutcome> {
  const admin = createAdminClient();
  const { data: project } = await admin
    .from("student_projects")
    .select("id, student_id, source_url, repo_meta, repo_status, last_analyzed_at")
    .eq("id", projectId)
    .maybeSingle();
  if (!project || project.student_id !== userId) return { ok: false, error: "Projet introuvable." };

  if (!project.source_url || !parseGitHubUrl(project.source_url)) {
    // Sources non GitHub : pas d'analyse automatique en phase 2 (preuve plus faible, section 9.3).
    await admin.from("project_evidence").delete().eq("project_id", projectId);
    await admin
      .from("student_projects")
      .update({ repo_status: "unchecked", repo_meta: {}, last_analyzed_at: null })
      .eq("id", projectId);
    return { ok: true, status: "unchecked", cached: false, detected: 0 };
  }

  if (!force && project.repo_status === "ok" &&
      isCacheFresh(project.last_analyzed_at, project.repo_meta as { url?: string }, project.source_url)) {
    const { count } = await admin.from("project_evidence").select("id", { count: "exact" }).eq("project_id", projectId);
    return { ok: true, status: "ok", cached: true, detected: count ?? 0 };
  }

  if (!checkRateLimit(`gh:${userId}`, GITHUB_ANALYSIS_LIMIT.max, GITHUB_ANALYSIS_LIMIT.windowMs)) {
    return { ok: false, error: "Trop d'analyses en peu de temps. Réessayez dans une heure." };
  }

  const rules = await loadEvidenceRules(admin);
  const result = await analyzeRepository(project.source_url, createGitHubApi(), rules);

  await admin.from("project_evidence").delete().eq("project_id", projectId);
  if (result.evidence.length) {
    const { error } = await admin
      .from("project_evidence")
      .insert(result.evidence.map((e) => ({ ...e, project_id: projectId })));
    if (error) return { ok: false, error: "Enregistrement des preuves impossible." };
  }
  await admin
    .from("student_projects")
    .update({
      repo_status: result.status,
      repo_meta: result.meta,
      last_analyzed_at: result.meta.analyzed_at,
      source_type: "github",
    })
    .eq("id", projectId);

  return { ok: true, status: result.status, cached: false, detected: result.evidence.length };
}

async function pageAll<T>(q: () => any, max = 5000): Promise<T[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out: T[] = [];
  for (let from = 0; from < max; from += 1000) {
    const { data } = await q().range(from, from + 999);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** Référentiels complets pour les listes avec recherche (phase 10) : compétences, entreprises, certifications. */
export async function loadSearchData(supabase: SupabaseClient) {
  const [skills, companies, certs] = await Promise.all([
    pageAll<{ skill_id: string; label: string }>(() => supabase.from("skills").select("skill_id, label").eq("review_status", "validated").order("label")),
    pageAll<{ name: string; city: string | null }>(() => supabase.from("companies").select("name, city").order("name")),
    pageAll<{ cert_id: string; name: string; category_id: string; status: string; certification_issuers: { name: string } | null }>(
      () => supabase.from("certification_catalog").select("cert_id, name, category_id, status, certification_issuers(name)").eq("review_status", "validated").neq("status", "retire").order("name")),
  ]);
  const seen = new Set<string>();
  return {
    skills,
    companies: companies.filter((c) => (seen.has(c.name.toLowerCase()) ? false : (seen.add(c.name.toLowerCase()), true)))
      .map((c) => ({ value: c.name, label: c.name, hint: c.city })),
    certifications: certs.map((c) => ({ cert_id: c.cert_id, name: c.name, issuer: c.certification_issuers?.name ?? "", category_id: c.category_id })),
  };
}

/** Données de référence des formulaires (lecture publique). */
export async function loadReferenceData(supabase: SupabaseClient) {
  const [config, tasks, missions, institutions] = await Promise.all([
    supabase.from("app_config").select("key, value").in("key", ["cities", "sectors", "study_levels", "student_default_institution_types"]),
    supabase.from("task_taxonomy").select("task_id, label_fr").order("label_fr"),
    supabase.from("mission_taxonomy").select("mission_id, label_fr").order("label_fr"),
    supabase
      .from("institutions")
      .select("etablissement_id, nom, abreviation, ville, type, pertinence_it")
      .order("nom")
      .range(0, 1999),
  ]);
  const cfg = Object.fromEntries((config.data ?? []).map((r) => [r.key, r.value])) as Record<string, string[]>;
  return {
    cities: cfg.cities ?? [],
    sectors: cfg.sectors ?? [],
    studyLevels: cfg.study_levels ?? [],
    defaultInstitutionTypes: cfg.student_default_institution_types ?? [],
    tasks: (tasks.data ?? []) as { task_id: string; label_fr: string }[],
    missions: (missions.data ?? []) as { mission_id: string; label_fr: string }[],
    institutions: (institutions.data ?? []) as {
      etablissement_id: string; nom: string; abreviation: string | null; ville: string | null;
      type: string; pertinence_it: string | null;
    }[],
  };
}

export async function skillLabels(supabase: SupabaseClient, ids: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return {};
  const { data } = await supabase.from("skills").select("skill_id, label").in("skill_id", unique);
  return Object.fromEntries((data ?? []).map((s) => [s.skill_id, s.label]));
}
