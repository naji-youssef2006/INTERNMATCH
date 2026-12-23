/**
 * Moteur de score (section 8) : fonction pure, déterministe, explicable.
 * total = Σ W × S, S = min(1, obtenus / max). Le moteur classe, il n'élimine jamais.
 */
import {
  DEFAULT_TIER_POINTS, ENGINE_VERSION, type BreakdownItem, type Candidate, type CandidateCertification,
  type EvidenceLevel, type OfferRules, type ProfileMode, type ScoreResult, type ScoringConfig, type Tier,
} from "./types";

export class ScoringError extends Error {}

const RANK: Record<EvidenceLevel, number> = { proven: 3, link: 2, declared: 1, failed: 0 };
const EVIDENCE_FR: Record<EvidenceLevel, string> = {
  proven: "prouvé", link: "lien fourni", declared: "déclaré", failed: "vérification échouée",
};
const fmt = (n: number) => (Math.round(n * 100) / 100).toString().replace(".", ",");
const safe = (n: number) => (Number.isFinite(n) ? n : 0);
const ratio = (o: number, m: number) => (m > 0 ? Math.min(1, Math.max(0, o / m)) : 0);

export function multiplier(level: EvidenceLevel, cfg: ScoringConfig): number {
  return cfg.verificationEnabled ? cfg.multipliers[level] : 1;
}

/** Force d'une preuve : confiance du niveau de preuve (phase 9) si connue, sinon ordre historique. */
const LEGACY_STRENGTH: Record<EvidenceLevel, number> = { proven: 1, link: 0.6, declared: 0.3, failed: 0 };
type Evid = { evidence: EvidenceLevel; confidence?: number };
const strength = (i: Evid) => i.confidence ?? LEGACY_STRENGTH[i.evidence];
/** Confiance retenue pour l'indice de preuve : 1 si prouvé, sinon la confiance du niveau de preuve (0 par défaut). */
const trustOf = (i: Evid) => i.confidence ?? (i.evidence === "proven" ? 1 : 0);
/** Multiplicateur d'un élément de projet : mode test = 1 ; mode final = confiance du niveau, sinon tableau 8.2. */
function itemMultiplier(i: Evid, cfg: ScoringConfig): number {
  return cfg.verificationEnabled ? (i.confidence ?? cfg.multipliers[i.evidence]) : 1;
}

/** Union des preuves : meilleure preuve d'un élément sur l'ensemble des projets. */
function bestEvidence<T extends Evid>(
  items: { project: string; item: T }[],
): { project: string; item: T } | null {
  let best: { project: string; item: T } | null = null;
  for (const x of items) {
    const a = strength(x.item);
    const b = best ? strength(best.item) : -1;
    if (!best || a > b || (a === b && RANK[x.item.evidence] > RANK[best.item.evidence]) ||
        (a === b && RANK[x.item.evidence] === RANK[best.item.evidence] && x.project < best.project)) best = x;
  }
  return best;
}

export function validateRules(rules: OfferRules): void {
  const w = rules.weights;
  for (const v of [w.projects, w.certifications, w.experiences]) {
    if (!Number.isFinite(v) || v < 0 || v > 100) throw new ScoringError("Pondération invalide (0 à 100).");
  }
  if (Math.abs(w.projects + w.certifications + w.experiences - 100) > 1e-9) {
    throw new ScoringError("La somme des pondérations doit faire exactement 100.");
  }
  const has = criteriaPresence(rules);
  if (w.projects > 0 && !has.projects) throw new ScoringError("Projets : aucun critère défini, le poids doit être 0.");
  if (w.certifications > 0 && !has.certifications) throw new ScoringError("Certifications : aucune catégorie choisie, le poids doit être 0.");
  if (w.experiences > 0 && !has.experiences) throw new ScoringError("Expériences : aucun critère défini, le poids doit être 0.");
}

export function criteriaPresence(rules: OfferRules) {
  const p = rules.projects;
  const e = rules.experiences;
  return {
    projects: p.requiredTools.length + p.desiredTools.length + p.tasks.length + p.reliability.length > 0,
    certifications: rules.certifications.categories.length > 0 && rules.certifications.capPoints > 0,
    experiences: Boolean(e.duration) || e.missions.length + e.positionTypes.length + e.sectors.length > 0,
  };
}

/* ------------------------------ Projets (8.3) ------------------------------ */

function scoreProjects(rules: OfferRules, c: Candidate, cfg: ScoringConfig, out: BreakdownItem[]) {
  const L = (k: string) => rules.labels?.[k] ?? k;
  let obtained = 0;
  let max = 0;
  const tool = (criterion: string, label: string, r: { skill_id: string; points: number }) => {
    max += r.points;
    const found = bestEvidence(c.projects.flatMap((p) =>
      p.skills.filter((s) => s.skill_id === r.skill_id).map((s) => ({ project: p.name, item: s }))));
    const got = found ? r.points * itemMultiplier(found.item, cfg) : 0;
    obtained += got;
    out.push({
      category: "projects", criterion, key: r.skill_id, points_possible: r.points, points_obtained: got,
      evidence: found?.item.evidence ?? null, verified: found ? trustOf(found.item) >= 1 : false,
      confidence: found ? trustOf(found.item) : 0,
      reason: found
        ? `+${fmt(got)} : ${label} ${L(r.skill_id)} ${EVIDENCE_FR[found.item.evidence]} dans le projet « ${found.project} »${found.item.detail ? ` (${found.item.detail})` : ""}`
        : `0 : ${label} ${L(r.skill_id)} absent des projets`,
    });
  };
  for (const r of rules.projects.requiredTools) tool("required_tool", "outil indispensable", r);
  for (const r of rules.projects.desiredTools) tool("desired_tool", "outil souhaitable", r);

  // Phase 10 : outils pertinents en plus de ceux listés (même catégorie que les outils de l'offre).
  // Cumul progressif sans plafond précoce : bonus = unité × √(Σ multiplicateurs). S_projets reste ≤ 1.
  const related = new Set(rules.projects.relatedTools ?? []);
  if (related.size) {
    const listed = new Set([...rules.projects.requiredTools, ...rules.projects.desiredTools].map((r) => r.skill_id));
    const best = new Map<string, Evid & { project: string }>();
    for (const p of c.projects) {
      for (const s of p.skills) {
        if (!related.has(s.skill_id) || listed.has(s.skill_id)) continue;
        const prev = best.get(s.skill_id);
        if (!prev || strength(s) > strength(prev)) best.set(s.skill_id, { ...s, project: p.name });
      }
    }
    if (best.size) {
      const items = [...best.entries()].sort((a, b) => a[0].localeCompare(b[0]));
      const k = items.reduce((s, [, e]) => s + itemMultiplier(e, cfg), 0);
      const got = safe(RELATED_TOOLS_PARAMS.unitPoints * Math.sqrt(k));
      const conf = k > 0 ? items.reduce((s, [, e]) => s + trustOf(e) * itemMultiplier(e, cfg), 0) / k : 0;
      obtained += got;
      out.push({
        category: "projects", criterion: "related_tool", key: "related_tools", points_possible: 0, points_obtained: got,
        evidence: conf >= 1 ? "proven" : "declared", verified: conf >= 1, confidence: conf,
        reason: `+${fmt(got)} : ${items.length} outil(s) pertinent(s) en plus (${items.map(([id]) => L(id)).join(", ")})`,
      });
    }
  }

  for (const r of rules.projects.tasks) {
    max += r.points;
    const found = bestEvidence(c.projects.flatMap((p) =>
      p.tasks.filter((t) => t.task_id === r.task_id).map((t) => ({ project: p.name, item: t }))));
    const got = found ? r.points * itemMultiplier(found.item, cfg) : 0;
    obtained += got;
    out.push({
      category: "projects", criterion: "task", key: r.task_id, points_possible: r.points, points_obtained: got,
      evidence: found?.item.evidence ?? null, verified: found ? trustOf(found.item) >= 1 : false,
      confidence: found ? trustOf(found.item) : 0,
      reason: found ? `+${fmt(got)} : tâche ${L(r.task_id)} réalisée dans « ${found.project} »` : `0 : tâche ${L(r.task_id)} non réalisée`,
    });
  }

  const days = (iso: string | null) => (iso ? (cfg.now.getTime() - new Date(iso).getTime()) / 86_400_000 : Infinity);
  const signals = {
    public_link: c.projects.find((p) => p.publicRepo),
    active_repo: c.projects.find((p) => p.publicRepo && days(p.pushedAt) <= cfg.activeRepo.maxDaysSincePush && p.commits >= cfg.activeRepo.minCommits),
    role_specified: c.projects.find((p) => p.isTeam && (p.roleText?.trim().length ?? 0) >= cfg.roleMinChars),
  };
  const labels = { public_link: "lien public", active_repo: "dépôt actif", role_specified: "rôle précisé" };
  for (const r of rules.projects.reliability) {
    max += r.points;
    const p = signals[r.signal];
    const got = p ? r.points : 0;
    obtained += got;
    out.push({
      category: "projects", criterion: "reliability_signal", key: r.signal, points_possible: r.points, points_obtained: got,
      evidence: p ? "proven" : null, verified: Boolean(p) && r.signal !== "role_specified",
      reason: p ? `+${fmt(got)} : ${labels[r.signal]} (projet « ${p.name} »)` : `0 : signal « ${labels[r.signal]} » absent`,
    });
  }
  return { obtained: safe(obtained), max };
}

/* ------------------------------ Certifications (8.4) ------------------------------ */

export function resolveTier(cert: CandidateCertification, category: string, rules: OfferRules): { tier: Tier; points: number; source: string } {
  const cr = rules.certifications;
  const base = (t: Tier) => cr.tierPoints[category]?.[t] ?? DEFAULT_TIER_POINTS[t];
  if (cert.pending) return { tier: 3, points: base(3), source: "en attente de validation" };
  const byCert = cert.cert_id ? cr.certRules.find((r) => r.cert_id === cert.cert_id && r.category_id === category) : undefined;
  if (byCert) return { tier: byCert.tier, points: byCert.points, source: "règle de l'offre (certification)" };
  const byIssuer = cert.issuer_id ? cr.issuerRules.find((r) => r.issuer_id === cert.issuer_id && r.category_id === category) : undefined;
  if (byIssuer) return { tier: byIssuer.tier, points: byIssuer.points, source: "règle de l'offre (émetteur)" };
  const t = (cert.default_tier ?? 3) as Tier;
  return { tier: t, points: base(t), source: cert.default_tier ? "niveau par défaut du catalogue" : "niveau 3 par défaut" };
}

function scoreCertifications(rules: OfferRules, c: Candidate, cfg: ScoringConfig, out: BreakdownItem[]) {
  const cr = rules.certifications;
  const max = cr.categories.length ? cr.capPoints : 0;
  let obtained = 0;
  for (const category of [...cr.categories].sort()) {
    const scored = c.certifications
      .filter((x) => x.category_id === category)
      .map((x) => {
        const t = resolveTier(x, category, rules);
        const v = multiplier(x.verification, cfg);
        const expired = x.expires_at ? new Date(x.expires_at).getTime() < cfg.now.getTime() : false;
        const factor = expired ? cr.expiredFactor : 1;
        return { x, t, v, expired, value: safe(t.points * v * factor) };
      })
      .sort((a, b) => b.value - a.value || a.x.name.localeCompare(b.x.name) || a.x.id.localeCompare(b.x.id));
    scored.forEach((s, i) => {
      const counted = i < cr.maxPerCategory;
      if (counted) obtained += s.value;
      out.push({
        category: "certifications", criterion: "certification", key: s.x.cert_id ?? s.x.name,
        points_possible: s.t.points, points_obtained: counted ? s.value : 0, evidence: s.x.verification,
        verified: s.x.verification === "proven" || (!s.x.pending && Boolean(s.x.cert_id)),
        reason: counted
          ? `+${fmt(s.value)} : ${s.x.name} (niveau ${s.t.tier}, ${s.t.source}${s.expired ? ", expirée" : ""})`
          : `0 : ${s.x.name} non comptée (au plus ${cr.maxPerCategory} par catégorie)`,
      });
    });
  }
  return { obtained: safe(obtained), max };
}

/* ------------------------------ Expériences (8.5) ------------------------------ */

function scoreExperiences(rules: OfferRules, c: Candidate, out: BreakdownItem[]) {
  const L = (k: string) => rules.labels?.[k] ?? k;
  const er = rules.experiences;
  const missionSet = new Set(er.missions.filter((m) => m.points > 0).map((m) => m.mission_id));
  const typeSet = new Set(er.positionTypes.filter((m) => m.points > 0).map((m) => m.value));
  const sectorSet = new Set(er.sectors.filter((m) => m.points > 0).map((m) => m.value));
  const relevant = c.experiences.filter((x) =>
    x.missions.some((m) => missionSet.has(m)) ||
    (x.position_type !== null && typeSet.has(x.position_type)) ||
    (x.sector !== null && sectorSet.has(x.sector)));

  let obtained = 0;
  let max = 0;
  if (er.duration) {
    const d = er.duration;
    max += Math.max(d.over24, d.from12to24, d.under12);
    const months = relevant.reduce((s, x) => s + Math.max(0, safe(x.months)), 0);
    const got = relevant.length === 0 ? 0 : months > 24 ? d.over24 : months >= 12 ? d.from12to24 : d.under12;
    obtained += got;
    out.push({
      category: "experiences", criterion: "duration", key: "duration", points_possible: Math.max(d.over24, d.from12to24, d.under12),
      points_obtained: got, evidence: relevant.length ? "declared" : null,
      reason: relevant.length ? `+${fmt(got)} : ${months} mois d'expérience pertinente` : "0 : aucune expérience pertinente",
    });
  }
  const once = (criterion: string, rulesList: { key: string; points: number }[], has: (k: string) => string | undefined, label: string) => {
    for (const r of rulesList) {
      max += r.points;
      const where = has(r.key);
      const got = where ? r.points : 0;
      obtained += got;
      out.push({
        category: "experiences", criterion, key: r.key, points_possible: r.points, points_obtained: got,
        evidence: where ? "declared" : null,
        reason: where ? `+${fmt(got)} : ${label} ${L(r.key)} (${where})` : `0 : ${label} ${L(r.key)} absent`,
      });
    }
  };
  once("mission", er.missions.map((m) => ({ key: m.mission_id, points: m.points })),
    (k) => c.experiences.find((x) => x.missions.includes(k))?.label, "mission");
  once("position_type", er.positionTypes.map((m) => ({ key: m.value, points: m.points })),
    (k) => c.experiences.find((x) => x.position_type === k)?.label, "type de poste");
  once("sector", er.sectors.map((m) => ({ key: m.value, points: m.points })),
    (k) => c.experiences.find((x) => x.sector === k)?.label, "secteur");
  return { obtained: safe(obtained), max };
}

/* ------------------------------ Total ------------------------------ */

export function scoreCandidate(rules: OfferRules, candidate: Candidate, cfg: ScoringConfig): ScoreResult {
  validateRules(rules);
  const breakdown: BreakdownItem[] = [];
  const p = scoreProjects(rules, candidate, cfg, breakdown);
  const ce = scoreCertifications(rules, candidate, cfg, breakdown);
  const ex = scoreExperiences(rules, candidate, breakdown);
  const s_projects = ratio(p.obtained, p.max);
  const s_certifications = ratio(ce.obtained, ce.max);
  const s_experiences = ratio(ex.obtained, ex.max);
  const w = rules.weights;
  const base = Math.min(100, Math.max(0, safe(w.projects * s_projects + w.certifications * s_certifications + w.experiences * s_experiences)));
  const points = { projects: p, certifications: ce, experiences: ex };
  const mode = rules.profileMode ?? "standard";
  const proven = provenShares(breakdown, points);
  const adjustment = profileAdjustment(mode, w, { projects: s_projects, certifications: s_certifications, experiences: s_experiences }, proven);
  const total = Math.min(100, Math.max(0, safe(base + adjustment)));
  return {
    engine_version: ENGINE_VERSION, total, s_projects, s_certifications, s_experiences, points, breakdown,
    base_total: base, profile_mode: mode, profile_adjustment: total - base, trust_score: trustScore(breakdown, points, w),
  };
}

/* ------------------------------ Phase 8 : fiabilité et stratégie de profil ------------------------------ */

type CatKey = "projects" | "certifications" | "experiences";
const CAT_ORDER: CatKey[] = ["projects", "certifications", "experiences"];

/** Paramètres nommés des stratégies de profil (section 0.4 : configurables, une seule source). */
/** Bonus des outils pertinents non listés (phase 10) : unité × √(nombre pondéré d'outils). */
export const RELATED_TOOLS_PARAMS = { unitPoints: 0.5 } as const;

export const PROFILE_MODE_PARAMS = { balancedGamma: 0.12, specialistThreshold: 0.85, specialistBonusCap: 8 } as const;

/**
 * Indice de preuve (0 à 100) : part des points, pondérés comme dans le total, issus de preuves vérifiées
 * (dépôt analysé, badge vérifié, certification validée au catalogue). N'affecte jamais le total.
 */
export function trustScore(breakdown: BreakdownItem[], points: ScoreResult["points"], weights: OfferRules["weights"]): number {
  let raw = 0;
  let verified = 0;
  for (const b of breakdown) {
    const max = points[b.category].max;
    if (max <= 0 || b.points_obtained <= 0) continue;
    const c = (weights[b.category] * b.points_obtained) / max;
    raw += c;
    verified += c * Math.min(1, Math.max(0, b.confidence ?? (b.verified ? 1 : 0)));
  }
  return raw > 0 ? safe((100 * verified) / raw) : 0;
}

/** Maîtrise prouvée par catégorie : points vérifiés / points possibles (0 à 1). */
export function provenShares(breakdown: BreakdownItem[], points: ScoreResult["points"]): Record<CatKey, number> {
  const out: Record<CatKey, number> = { projects: 0, certifications: 0, experiences: 0 };
  for (const b of breakdown) if (b.verified) out[b.category] += b.points_obtained;
  for (const k of CAT_ORDER) out[k] = ratio(out[k], points[k].max);
  return out;
}

/**
 * Ajustement selon la stratégie de l'offre (en points sur 100) :
 * - standard : 0 ;
 * - balanced : −γ·√(Σ wᵢ(1 − sᵢ)²) (poids normalisés, ×100), favorise les profils réguliers à moyenne égale ;
 * - specialist : bonus plafonné si la maîtrise prouvée du critère au poids le plus élevé dépasse 85 %.
 */
export function profileAdjustment(
  mode: ProfileMode, weights: OfferRules["weights"], s: Record<CatKey, number>, proven: Record<CatKey, number>,
  params = PROFILE_MODE_PARAMS,
): number {
  if (mode === "balanced") {
    let sum = 0;
    for (const k of CAT_ORDER) if (weights[k] > 0) sum += (weights[k] / 100) * (1 - s[k]) ** 2;
    return -Math.min(100, Math.max(0, 100 * params.balancedGamma * Math.sqrt(sum)));
  }
  if (mode === "specialist") {
    const top = [...CAT_ORDER].filter((k) => weights[k] > 0).sort((a, b) => weights[b] - weights[a])[0];
    if (!top || proven[top] <= params.specialistThreshold) return 0;
    return params.specialistBonusCap * Math.min(1, (proven[top] - params.specialistThreshold) / (1 - params.specialistThreshold));
  }
  return 0;
}

export const displayScore = (total: number) => (Math.round(total * 10) / 10).toFixed(1);
export const compatibility = (total: number) => Math.round(total);

/* ------------------------------ Classement (8.7) ------------------------------ */

export type TieBreak = "total" | "projects" | "certifications" | "applied_at" | null;
export type Ranked<T> = T & { rank: number; tieBreak: TieBreak };

export function rankCandidates<T extends { result: ScoreResult; appliedAt: string }>(items: T[]): Ranked<T>[] {
  const sorted = [...items].sort((a, b) =>
    b.result.total - a.result.total ||
    b.result.s_projects - a.result.s_projects ||
    b.result.s_certifications - a.result.s_certifications ||
    a.appliedAt.localeCompare(b.appliedAt));
  return sorted.map((x, i) => {
    const prev = sorted[i - 1];
    let tieBreak: TieBreak = null;
    if (prev && prev.result.total === x.result.total) {
      tieBreak = prev.result.s_projects !== x.result.s_projects ? "projects"
        : prev.result.s_certifications !== x.result.s_certifications ? "certifications" : "applied_at";
    } else if (prev) tieBreak = "total";
    return { ...x, rank: i + 1, tieBreak };
  });
}
