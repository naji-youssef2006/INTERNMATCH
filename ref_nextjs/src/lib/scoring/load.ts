/**
 * Conversion des lignes de la base en entrées du moteur (offre, candidat, configuration),
 * puis calcul et enregistrement du score (score_results, avec les règles à la date du calcul).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { durationMonths } from "../profile/completeness";
import { projectProofTier } from "./proof";
import { scoreCandidate, validateRules } from "./engine";
import {
  DEFAULT_CONFIG, PROFILE_MODES, type Candidate, type ProfileMode, type EvidenceLevel, type OfferRules, type ReliabilitySignal,
  type ScoringConfig, type Tier,
} from "./types";

type Num = number | string;
const n = (v: Num | null | undefined) => Number(v ?? 0);

export async function loadOfferRules(db: SupabaseClient, offerId: string): Promise<OfferRules> {
  const [w, pr, cr, cs, er, pm] = await Promise.all([
    db.from("offer_weights").select("*").eq("offer_id", offerId).maybeSingle(),
    db.from("offer_project_rules").select("criterion, skill_id, value, points").eq("offer_id", offerId),
    db.from("offer_cert_rules").select("category_id, tier, points, issuer_id, cert_id").eq("offer_id", offerId),
    db.from("offer_cert_settings").select("*").eq("offer_id", offerId).maybeSingle(),
    db.from("offer_experience_rules").select("criterion, value, points").eq("offer_id", offerId),
    // Tolérant : avant la migration 0008, la colonne n'existe pas => stratégie standard.
    db.from("pfe_offers").select("profile_mode").eq("id", offerId).maybeSingle(),
  ]);
  const profileMode = (pm.error ? "standard" : (pm.data?.profile_mode ?? "standard")) as ProfileMode;
  const proj = (pr.data ?? []) as { criterion: string; skill_id: string | null; value: string | null; points: Num }[];
  const certs = (cr.data ?? []) as { category_id: string; tier: Tier; points: Num; issuer_id: string | null; cert_id: string | null }[];
  const exp = (er.data ?? []) as { criterion: string; value: string; points: Num }[];

  const base = certs.filter((c) => !c.issuer_id && !c.cert_id);
  const tierPoints: OfferRules["certifications"]["tierPoints"] = {};
  for (const c of base) (tierPoints[c.category_id] ??= {})[c.tier] = n(c.points);
  const dur = Object.fromEntries(exp.filter((e) => e.criterion === "duration").map((e) => [e.value, n(e.points)]));

  const skillIds = proj.map((r) => r.skill_id).filter((x): x is string => Boolean(x));
  const [sk, tk, ms] = await Promise.all([
    skillIds.length ? db.from("skills").select("skill_id, label, category_id").in("skill_id", skillIds) : Promise.resolve({ data: [] as { skill_id: string; label: string; category_id: string | null }[] }),
    db.from("task_taxonomy").select("task_id, label_fr"),
    db.from("mission_taxonomy").select("mission_id, label_fr"),
  ]);
  const labels: Record<string, string> = {};
  for (const x of sk.data ?? []) labels[x.skill_id] = x.label;
  // Phase 10 : outils pertinents = compétences validées des mêmes catégories que les outils listés.
  const toolCats = [...new Set((sk.data ?? []).map((x) => x.category_id).filter((x): x is string => Boolean(x)))];
  const { data: rel } = toolCats.length
    ? await db.from("skills").select("skill_id, label").in("category_id", toolCats).eq("review_status", "validated").limit(5000)
    : { data: [] as { skill_id: string; label: string }[] };
  const relatedTools = (rel ?? []).map((x) => x.skill_id).filter((id) => !skillIds.includes(id)).sort();
  for (const x of rel ?? []) labels[x.skill_id] ??= x.label;
  for (const x of tk.data ?? []) labels[x.task_id] = `« ${x.label_fr} »`;
  for (const x of ms.data ?? []) labels[x.mission_id] = `« ${x.label_fr} »`;

  return {
    labels,
    profileMode: PROFILE_MODES.includes(profileMode) ? profileMode : "standard",
    weights: {
      projects: n(w.data?.w_projects), certifications: n(w.data?.w_certifications), experiences: n(w.data?.w_experiences),
    },
    projects: {
      requiredTools: proj.filter((r) => r.criterion === "required_tool" && r.skill_id).map((r) => ({ skill_id: r.skill_id!, points: n(r.points) })),
      desiredTools: proj.filter((r) => r.criterion === "desired_tool" && r.skill_id).map((r) => ({ skill_id: r.skill_id!, points: n(r.points) })),
      tasks: proj.filter((r) => r.criterion === "task" && r.value).map((r) => ({ task_id: r.value!, points: n(r.points) })),
      reliability: proj.filter((r) => r.criterion === "reliability_signal" && r.value)
        .map((r) => ({ signal: r.value as ReliabilitySignal, points: n(r.points) })),
      relatedTools,
    },
    certifications: {
      categories: [...new Set(base.map((c) => c.category_id))].sort(),
      tierPoints,
      certRules: certs.filter((c) => c.cert_id).map((c) => ({ cert_id: c.cert_id!, category_id: c.category_id, tier: c.tier, points: n(c.points) })),
      issuerRules: certs.filter((c) => c.issuer_id && !c.cert_id).map((c) => ({ issuer_id: c.issuer_id!, category_id: c.category_id, tier: c.tier, points: n(c.points) })),
      capPoints: cs.data ? n(cs.data.cap_points) : 10,
      maxPerCategory: cs.data ? n(cs.data.max_certs_per_category) : 2,
      expiredFactor: cs.data ? n(cs.data.expired_factor) : 0.5,
    },
    experiences: {
      duration: Object.keys(dur).length
        ? { over24: dur.over_24m ?? 0, from12to24: dur["12_24m"] ?? 0, under12: dur.under_12m ?? 0 }
        : null,
      missions: exp.filter((e) => e.criterion === "mission").map((e) => ({ mission_id: e.value, points: n(e.points) })),
      positionTypes: exp.filter((e) => e.criterion === "position_type").map((e) => ({ value: e.value, points: n(e.points) })),
      sectors: exp.filter((e) => e.criterion === "sector").map((e) => ({ value: e.value, points: n(e.points) })),
    },
  };
}

const VERIF: Record<string, EvidenceLevel> = { declared: "declared", link_provided: "link", auto_verified: "proven", failed: "failed" };

export async function loadCandidate(db: SupabaseClient, studentId: string, today = new Date()): Promise<Candidate> {
  const [p, c, e] = await Promise.all([
    db.from("student_projects")
      .select("*, project_evidence(skill_id, signal_detail)") // « * » : tolérant avant la migration 0009
      .eq("student_id", studentId),
    db.from("student_certifications")
      .select("id, raw_name, review_status, proposed_category_id, verification_status, expires_at, certification_catalog(cert_id, name, issuer_id, category_id, default_tier)")
      .eq("student_id", studentId),
    db.from("student_experiences").select("id, company_name, position, position_type, sector, start_date, end_date, missions").eq("student_id", studentId),
  ]);

  type P = {
    id: string; name: string; source_url: string | null; source_type: string | null; repo_status: string | null;
    repo_meta: { pushed_at?: string | null; commits_count?: number } | null; is_team_project: boolean | null; role_text: string | null;
    declared_skills: string[] | null; declared_tasks: string[] | null; project_evidence: { skill_id: string; signal_detail: string | null }[];
    demo_url?: string | null; video_url?: string | null; architecture?: string | null; attestation_ref?: string | null;
  };
  const projects = ((p.data ?? []) as unknown as P[]).map((x) => {
    const publicRepo = x.repo_status === "ok";
    // Phase 9 : niveau de preuve du projet (dépôt, démo, attestation, vidéo + architecture, déclaratif).
    const proof = projectProofTier(x);
    const declaredLevel: EvidenceLevel = proof.tier === 1 ? "proven" : proof.tier === 2 || x.source_url ? "link" : "declared";
    const proven = new Map(x.project_evidence.map((ev) => [ev.skill_id, ev.signal_detail ?? undefined]));
    const skills = [
      ...[...proven].map(([skill_id, detail]) => ({ skill_id, evidence: "proven" as const, detail })),
      ...(x.declared_skills ?? []).filter((s) => !proven.has(s)).map((skill_id) => ({ skill_id, evidence: declaredLevel, confidence: proof.confidence, detail: `niveau de preuve ${proof.tier} : ${proof.reason}` })),
    ];
    return {
      id: x.id, name: x.name, skills,
      proofTier: proof.tier,
      tasks: (x.declared_tasks ?? []).map((task_id) => ({ task_id, evidence: declaredLevel, confidence: proof.confidence })),
      publicRepo, pushedAt: x.repo_meta?.pushed_at ?? null, commits: Number(x.repo_meta?.commits_count ?? 0),
      isTeam: Boolean(x.is_team_project), roleText: x.role_text,
    };
  });

  type C = {
    id: string; raw_name: string; review_status: string; proposed_category_id: string | null; verification_status: string;
    expires_at: string | null;
    certification_catalog: { cert_id: string; name: string; issuer_id: string; category_id: string; default_tier: number } | null;
  };
  const certifications = ((c.data ?? []) as unknown as C[]).map((x) => {
    const pending = x.review_status === "pending_review" || !x.certification_catalog;
    return {
      id: x.id, name: x.certification_catalog?.name ?? x.raw_name,
      cert_id: x.certification_catalog?.cert_id ?? null, issuer_id: x.certification_catalog?.issuer_id ?? null,
      category_id: x.certification_catalog?.category_id ?? x.proposed_category_id,
      default_tier: (x.certification_catalog?.default_tier ?? null) as Tier | null,
      pending, verification: VERIF[x.verification_status] ?? "declared", expires_at: x.expires_at,
    };
  });

  type E = { id: string; company_name: string; position: string | null; position_type: string | null; sector: string | null; start_date: string | null; end_date: string | null; missions: string[] | null };
  const experiences = ((e.data ?? []) as E[]).map((x) => ({
    id: x.id, label: [x.position, x.company_name].filter(Boolean).join(" · "),
    months: durationMonths(x.start_date, x.end_date, today) ?? 0,
    missions: x.missions ?? [], position_type: x.position_type, sector: x.sector,
  }));
  return { projects, certifications, experiences };
}

export async function loadScoringConfig(db: SupabaseClient, now = new Date()): Promise<ScoringConfig> {
  const { data } = await db.from("app_config").select("key, value")
    .in("key", ["active_repo_thresholds", "evidence_multipliers", "role_specified_min_chars"]);
  const cfg = Object.fromEntries((data ?? []).map((r) => [r.key, r.value])) as Record<string, unknown>;
  const ar = cfg.active_repo_thresholds as { max_days_since_push?: number; min_commits?: number } | undefined;
  const m = cfg.evidence_multipliers as Partial<Record<"proven" | "link_accessible" | "declared" | "failed", number>> | undefined;
  return {
    verificationEnabled: process.env.VERIFICATION_ENABLED === "true",
    now,
    activeRepo: {
      maxDaysSincePush: ar?.max_days_since_push ?? DEFAULT_CONFIG.activeRepo.maxDaysSincePush,
      minCommits: ar?.min_commits ?? DEFAULT_CONFIG.activeRepo.minCommits,
    },
    roleMinChars: Number(cfg.role_specified_min_chars ?? DEFAULT_CONFIG.roleMinChars),
    multipliers: {
      proven: m?.proven ?? 1, link: m?.link_accessible ?? 0.6, declared: m?.declared ?? 0.3, failed: m?.failed ?? 0,
    },
  };
}

export async function scoreStudentForOffer(db: SupabaseClient, offerId: string, studentId: string) {
  const [rules, candidate, cfg] = await Promise.all([loadOfferRules(db, offerId), loadCandidate(db, studentId), loadScoringConfig(db)]);
  return { rules, result: scoreCandidate(rules, candidate, cfg) };
}

/**
 * Recalcule toutes les candidatures d'une offre après un changement de règles.
 * Les anciens scores sont conservés (historique) ; le plus récent fait foi. Ne change aucun statut.
 */
export async function recomputeOffer(admin: SupabaseClient, offerId: string): Promise<number> {
  const { data } = await admin.from("applications").select("id").eq("offer_id", offerId);
  const ids = (data ?? []).map((a) => a.id);
  if (!ids.length) return 0;
  // Règles invalides (ex. pondérations incomplètes) : pas de recalcul, l'ancien score reste affiché.
  try {
    validateRules(await loadOfferRules(admin, offerId));
  } catch {
    return 0;
  }
  for (const id of ids) await computeAndStoreScore(admin, id);
  return ids.length;
}

/** Calcule et enregistre le score d'une candidature (clé service). Conserve engine_version et les règles. */
export async function computeAndStoreScore(admin: SupabaseClient, applicationId: string) {
  const { data: app, error } = await admin.from("applications").select("id, offer_id, student_id").eq("id", applicationId).single();
  if (error || !app) throw new Error("Candidature introuvable.");
  const { rules, result } = await scoreStudentForOffer(admin, app.offer_id, app.student_id);
  const { error: e2 } = await admin.from("score_results").insert({
    application_id: app.id, offer_id: app.offer_id, student_id: app.student_id,
    engine_version: result.engine_version, total: result.total,
    s_projects: result.s_projects, s_certifications: result.s_certifications, s_experiences: result.s_experiences,
    breakdown: {
      items: result.breakdown, points: result.points, rules,
      trust_score: result.trust_score, base_total: result.base_total, profile_mode: result.profile_mode,
      profile_adjustment: result.profile_adjustment,
    },
  });
  if (e2) throw new Error("Enregistrement du score impossible.");
  return result;
}
