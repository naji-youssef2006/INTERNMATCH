/**
 * Liste classée des candidats d'une offre (section 6, après publication).
 * Lecture sous RLS (le RH ne voit que les candidats de ses offres). Filtres purs, testés.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { rankCandidates, type TieBreak } from "../scoring/engine";
import type { BreakdownItem, ScoreResult } from "../scoring/types";

export const STATUS_LABELS: Record<string, string> = {
  submitted: "reçue", shortlisted: "présélectionnée", interview: "entretien", rejected: "refusée", accepted: "acceptée",
};

export type CandidateRow = {
  applicationId: string;
  studentId: string;
  status: string;
  appliedAt: string;
  fullName: string;
  city: string | null;
  institution: string | null;
  institutionId: string | null;
  certCategories: string[];
  provenSkills: string[];
  score: { total: number; s_projects: number; s_certifications: number; s_experiences: number; computed_at: string; engine_version: string } | null;
  breakdown: BreakdownItem[];
  rank: number;
  tieBreak: TieBreak;
  /** Phase 8 : indice de preuve (0 à 100), absent pour un score calculé avant la phase 8. */
  trustScore?: number | null;
  /** Points obtenus / possibles par catégorie (décomposition de la note). */
  points?: Record<"projects" | "certifications" | "experiences", { obtained: number; max: number }> | null;
  /** Stratégie appliquée au calcul (phase 8) : total avant ajustement et ajustement. */
  strategy?: { profile_mode: string; base_total: number | null; adjustment: number } | null;
};

export type CandidateFilters = {
  minScore?: number | null;
  city?: string | null;
  institutionId?: string | null;
  certCategory?: string | null;
  provenSkill?: string | null;
  status?: string | null;
  minTrust?: number | null;
};

/** Filtres de la liste : ils masquent, ils n'éliminent rien (le classement reste celui de tous les candidats). */
export function filterCandidates(rows: CandidateRow[], f: CandidateFilters): CandidateRow[] {
  return rows.filter((r) =>
    (f.minScore == null || (r.score?.total ?? 0) >= f.minScore) &&
    (!f.city || r.city === f.city) &&
    (!f.institutionId || r.institutionId === f.institutionId) &&
    (!f.certCategory || r.certCategories.includes(f.certCategory)) &&
    (!f.provenSkill || r.provenSkills.includes(f.provenSkill)) &&
    (!f.status || r.status === f.status) &&
    (f.minTrust == null || (r.trustScore ?? 0) >= f.minTrust));
}

/** Dernier score enregistré par candidature. */
export function latestScores<T extends { application_id: string; computed_at: string }>(rows: T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of rows) {
    const prev = out.get(r.application_id);
    if (!prev || r.computed_at > prev.computed_at) out.set(r.application_id, r);
  }
  return out;
}

export async function loadRankedCandidates(db: SupabaseClient, offerId: string): Promise<CandidateRow[]> {
  const { data: apps } = await db.from("applications").select("id, student_id, status, created_at").eq("offer_id", offerId);
  const list = apps ?? [];
  if (!list.length) return [];
  const ids = list.map((a) => a.student_id);

  const [scores, profiles, students, certs, projects] = await Promise.all([
    db.from("score_results").select("application_id, total, s_projects, s_certifications, s_experiences, computed_at, engine_version, breakdown").eq("offer_id", offerId),
    db.from("profiles").select("id, full_name, city").in("id", ids),
    db.from("student_profiles").select("profile_id, institution_id, institution_free_text, institutions(nom)").in("profile_id", ids),
    db.from("student_certifications").select("student_id, proposed_category_id, certification_catalog(category_id)").in("student_id", ids),
    db.from("student_projects").select("student_id, project_evidence(skill_id)").in("student_id", ids),
  ]);

  type S = { application_id: string; total: number; s_projects: number; s_certifications: number; s_experiences: number; computed_at: string; engine_version: string; breakdown: { items?: BreakdownItem[]; trust_score?: number; points?: CandidateRow["points"]; profile_mode?: string; base_total?: number; profile_adjustment?: number } };
  const latest = latestScores((scores.data ?? []) as S[]);
  const prof = new Map((profiles.data ?? []).map((p) => [p.id, p]));
  const stud = new Map(((students.data ?? []) as unknown as { profile_id: string; institution_id: string | null; institution_free_text: string | null; institutions: { nom: string } | null }[]).map((s) => [s.profile_id, s]));
  const catsBy = new Map<string, Set<string>>();
  for (const c of (certs.data ?? []) as unknown as { student_id: string; proposed_category_id: string | null; certification_catalog: { category_id: string } | null }[]) {
    const cat = c.certification_catalog?.category_id ?? c.proposed_category_id;
    if (cat) (catsBy.get(c.student_id) ?? catsBy.set(c.student_id, new Set()).get(c.student_id)!).add(cat);
  }
  const skillsBy = new Map<string, Set<string>>();
  for (const p of (projects.data ?? []) as unknown as { student_id: string; project_evidence: { skill_id: string }[] }[]) {
    const set = skillsBy.get(p.student_id) ?? skillsBy.set(p.student_id, new Set()).get(p.student_id)!;
    for (const e of p.project_evidence) set.add(e.skill_id);
  }

  const rows = list.map((a) => {
    const s = latest.get(a.id);
    const st = stud.get(a.student_id);
    const score = s ? {
      total: Number(s.total), s_projects: Number(s.s_projects ?? 0), s_certifications: Number(s.s_certifications ?? 0),
      s_experiences: Number(s.s_experiences ?? 0), computed_at: s.computed_at, engine_version: s.engine_version,
    } : null;
    return {
      applicationId: a.id, studentId: a.student_id, status: a.status, appliedAt: a.created_at,
      fullName: prof.get(a.student_id)?.full_name ?? "Candidat", city: prof.get(a.student_id)?.city ?? null,
      institution: st?.institutions?.nom ?? st?.institution_free_text ?? null, institutionId: st?.institution_id ?? null,
      certCategories: [...(catsBy.get(a.student_id) ?? [])], provenSkills: [...(skillsBy.get(a.student_id) ?? [])],
      score, breakdown: s?.breakdown?.items ?? [], trustScore: s?.breakdown?.trust_score ?? null, points: s?.breakdown?.points ?? null,
      strategy: s ? { profile_mode: s.breakdown?.profile_mode ?? "standard", base_total: s.breakdown?.base_total ?? null, adjustment: s.breakdown?.profile_adjustment ?? 0 } : null,
      // Pour le classement : un candidat sans score calculé vaut 0 (classé, jamais retiré).
      result: { total: score?.total ?? 0, s_projects: score?.s_projects ?? 0, s_certifications: score?.s_certifications ?? 0 } as ScoreResult,
    };
  });
  return rankCandidates(rows).map(({ result: _r, ...rest }) => rest);
}

/* ------------------------------ Phase 11 : dossier complet du candidat ------------------------------ */

export type Dossier = Awaited<ReturnType<typeof loadCandidateDossier>>;

/** Profil complet d'un candidat, lu sous RLS (le RH ne le voit que si l'étudiant a postulé à une de ses offres). */
export async function loadCandidateDossier(db: SupabaseClient, studentId: string) {
  const [profile, student, experiences, projects, certifications, missions, tasks] = await Promise.all([
    db.from("profiles").select("full_name, email, phone, city").eq("id", studentId).maybeSingle(),
    db.from("student_profiles").select("study_level, field, graduation_year, github_username, linkedin_url, institution_free_text, institutions(nom, ville)").eq("profile_id", studentId).maybeSingle(),
    db.from("student_experiences").select("*").eq("student_id", studentId).order("start_date", { ascending: false }),
    db.from("student_projects").select("*, project_evidence(skill_id, signal_type, signal_detail)").eq("student_id", studentId).order("created_at"),
    db.from("student_certifications").select("id, raw_name, raw_issuer, obtained_at, expires_at, verification_url, verification_status, review_status, certification_catalog(name, category_id, level, default_tier, certification_issuers(name))").eq("student_id", studentId),
    db.from("mission_taxonomy").select("mission_id, label_fr"),
    db.from("task_taxonomy").select("task_id, label_fr"),
  ]);
  const projectRows = (projects.data ?? []) as Record<string, unknown>[];
  const skillIds = [...new Set(projectRows.flatMap((p) => [
    ...((p.declared_skills as string[] | null) ?? []),
    ...((p.project_evidence as { skill_id: string }[] | null) ?? []).map((e) => e.skill_id),
  ]))];
  const { data: skills } = skillIds.length ? await db.from("skills").select("skill_id, label").in("skill_id", skillIds) : { data: [] };
  const labels: Record<string, string> = {};
  for (const s of skills ?? []) labels[s.skill_id] = s.label;
  for (const m of missions.data ?? []) labels[m.mission_id] = m.label_fr;
  for (const t of tasks.data ?? []) labels[t.task_id] ??= t.label_fr;
  return {
    profile: profile.data, student: student.data as unknown as {
      study_level: string | null; field: string | null; graduation_year: number | null; github_username: string | null;
      linkedin_url: string | null; institution_free_text: string | null; institutions: { nom: string; ville: string | null } | null;
    } | null,
    experiences: (experiences.data ?? []) as Record<string, unknown>[],
    projects: projectRows,
    certifications: (certifications.data ?? []) as unknown as {
      id: string; raw_name: string; raw_issuer: string | null; obtained_at: string | null; expires_at: string | null; verification_url: string | null;
      verification_status: string; review_status: string;
      certification_catalog: { name: string; category_id: string; level: string | null; default_tier: number; certification_issuers: { name: string } | null } | null;
    }[],
    labels,
  };
}