/**
 * Phase 8 : position dans la cohorte, coaching chiffré et simulateur « Et si... ? ».
 * Lecture seule : aucune écriture en base. Seuls des nombres agrégés (rang, effectif, seuils) sortent de ce module,
 * jamais l'identité ni les données d'un autre candidat.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { scoreCandidate, validateRules } from "./scoring/engine";
import { loadCandidate, loadOfferRules, loadScoringConfig } from "./scoring/load";
import { isOfferOpen } from "./offers/time";
import type { Candidate, OfferRules, ScoreResult, ScoringConfig, Tier } from "./scoring/types";
import { latestScores } from "./company/candidates";
import { CATEGORY_LABELS } from "./certifications/labels";
import { PROOF_TIER_CONFIDENCE } from "./scoring/proof";

export const hypothesisSchema = z.object({
  certIds: z.array(z.string().min(1).max(120)).max(10).default([]),
  projects: z.array(z.object({
    name: z.string().trim().max(120).optional(),
    kind: z.string().trim().max(60).optional(),
    skills: z.array(z.string().min(1).max(200)).max(20).default([]),
    tasks: z.array(z.string().min(1).max(60)).max(20).default([]),
    github: z.boolean().default(false),
    /** Niveau de preuve simulé (phase 12) : 1 = vérifié ... 4 = déclaratif. Absent : déduit de `github`. */
    proofTier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  })).max(5).default([]),
});
export type Hypothesis = z.infer<typeof hypothesisSchema>;

/** Rang (1 = meilleur), effectif et percentile (100 = tête de cohorte) d'un total parmi les autres totaux. */
export function cohortPosition(others: number[], total: number) {
  const n = others.length + 1;
  const rank = 1 + others.filter((t) => t > total + 1e-9).length;
  const percentile = n === 1 ? 100 : Math.round((100 * (n - rank)) / (n - 1));
  return { rank, n, percentile };
}

export type CatalogCert = {
  cert_id: string; name: string; issuer_id: string; issuer: string | null; category_id: string; default_tier: number;
};

/** Ajoute des éléments hypothétiques au candidat (copie, sans effet de bord). */
export function applyHypothesis(c: Candidate, h: Hypothesis, catalog: CatalogCert[], now: Date): Candidate {
  const byId = new Map(catalog.map((x) => [x.cert_id, x]));
  const held = new Set(c.certifications.map((x) => x.cert_id));
  return {
    ...c,
    projects: [
      ...c.projects,
      ...h.projects.map((p, i) => {
        // Même correspondance niveau -> preuve que le chargement réel (scoring/load.ts), pour un résultat réaliste.
        if (p.proofTier) {
          const confidence = PROOF_TIER_CONFIDENCE[p.proofTier];
          const evidence = p.proofTier === 1 ? ("proven" as const) : p.proofTier <= 3 ? ("link" as const) : ("declared" as const);
          return {
            id: `whatif-p${i}`, name: p.name || `Projet simulé ${i + 1}`, proofTier: p.proofTier,
            skills: p.skills.map((skill_id) => ({ skill_id, evidence, confidence })),
            tasks: p.tasks.map((task_id) => ({ task_id, evidence, confidence })),
            publicRepo: p.github, pushedAt: p.github ? now.toISOString() : null, commits: p.github ? 10 : 0, isTeam: false, roleText: null,
          };
        }
        return {
          id: `whatif-p${i}`, name: p.name || `Projet simulé ${i + 1}`,
          skills: p.skills.map((skill_id) => ({ skill_id, evidence: p.github ? ("proven" as const) : ("declared" as const) })),
          tasks: p.tasks.map((task_id) => ({ task_id, evidence: p.github ? ("link" as const) : ("declared" as const) })),
          publicRepo: p.github, pushedAt: p.github ? now.toISOString() : null, commits: p.github ? 10 : 0, isTeam: false, roleText: null,
        };
      }),
    ],
    certifications: [
      ...c.certifications,
      ...[...new Set(h.certIds)].filter((id) => byId.has(id) && !held.has(id)).map((id) => {
        const x = byId.get(id)!;
        return {
          id: `whatif-${id}`, name: x.name, cert_id: x.cert_id, issuer_id: x.issuer_id, category_id: x.category_id,
          default_tier: x.default_tier as Tier, pending: false, verification: "declared" as const, expires_at: null,
        };
      }),
    ],
  };
}

export type WhatIfContext = {
  /** null : simulation sur une offre sans candidature (aucune candidature créée). */
  applicationId: string | null; offerId: string; status: string;
  rules: OfferRules; candidate: Candidate; cfg: ScoringConfig; current: ScoreResult;
  /** Totaux anonymes des autres candidatures (jamais renvoyés au client). */
  others: number[];
  shortlistTotals: number[];
};

/**
 * Contexte de simulation : candidature de l'étudiant (vérifiée sous RLS), règles figées de l'offre
 * (enregistrées avec son dernier score) et totaux anonymes de la cohorte (clé service, nombres seulement).
 */
export async function loadWhatIfContext(
  userDb: SupabaseClient, admin: SupabaseClient, studentId: string, applicationId: string,
): Promise<WhatIfContext> {
  const { data: app } = await userDb.from("applications").select("id, offer_id, status")
    .eq("id", applicationId).eq("student_id", studentId).maybeSingle();
  if (!app) throw new Error("Candidature introuvable.");
  const [{ data: rows }, { data: apps }] = await Promise.all([
    admin.from("score_results").select("application_id, total, computed_at, breakdown").eq("offer_id", app.offer_id),
    admin.from("applications").select("id, status").eq("offer_id", app.offer_id),
  ]);
  const latest = latestScores((rows ?? []) as { application_id: string; total: number; computed_at: string; breakdown: unknown }[]);
  const rules = (latest.get(app.id)?.breakdown as { rules?: OfferRules } | undefined)?.rules;
  if (!rules) throw new Error("Score non disponible.");
  const status = new Map((apps ?? []).map((a) => [a.id, a.status]));
  const others = [...latest.values()].filter((r) => r.application_id !== app.id);
  const [candidate, cfg] = await Promise.all([loadCandidate(userDb, studentId), loadScoringConfig(userDb)]);
  return {
    applicationId: app.id, offerId: app.offer_id, status: app.status, rules, candidate, cfg,
    current: scoreCandidate(rules, candidate, cfg),
    others: others.map((r) => Number(r.total)),
    shortlistTotals: others.filter((r) => ["shortlisted", "interview", "accepted"].includes(status.get(r.application_id) ?? "")).map((r) => Number(r.total)),
  };
}

/**
 * Contexte de simulation sur une offre publiée, SANS candidature : si l'étudiant a déjà postulé, on reprend sa
 * candidature (règles figées, rang exact) ; sinon règles actuelles de l'offre (lues sous RLS : offre publiée) et
 * rang estimé parmi les candidatures existantes (totaux anonymes). Lecture seule : rien n'est créé.
 */
export async function loadOfferWhatIfContext(
  userDb: SupabaseClient, admin: SupabaseClient, studentId: string, offerId: string,
): Promise<WhatIfContext> {
  const [{ data: offer }, { data: mine }] = await Promise.all([
    userDb.from("pfe_offers").select("id, status, deadline_at").eq("id", offerId).maybeSingle(),
    userDb.from("applications").select("id").eq("offer_id", offerId).eq("student_id", studentId).maybeSingle(),
  ]);
  if (mine) return loadWhatIfContext(userDb, admin, studentId, mine.id);
  if (!offer || offer.status !== "published") throw new Error("Offre introuvable.");
  const [rules, { data: rows }, { data: apps }, candidate, cfg] = await Promise.all([
    loadOfferRules(userDb, offerId),
    admin.from("score_results").select("application_id, total, computed_at").eq("offer_id", offerId),
    admin.from("applications").select("id, status").eq("offer_id", offerId),
    loadCandidate(userDb, studentId),
    loadScoringConfig(userDb),
  ]);
  validateRules(rules);
  const latest = latestScores((rows ?? []) as { application_id: string; total: number; computed_at: string }[]);
  const status = new Map((apps ?? []).map((a) => [a.id, a.status]));
  const others = [...latest.values()];
  return {
    applicationId: null, offerId, status: isOfferOpen(offer) ? "simulation" : "closed", rules, candidate, cfg,
    current: scoreCandidate(rules, candidate, cfg),
    others: others.map((r) => Number(r.total)),
    shortlistTotals: others.filter((r) => ["shortlisted", "interview", "accepted"].includes(status.get(r.application_id) ?? "")).map((r) => Number(r.total)),
  };
}

/** Rang, écart au top 3 et au seuil de présélection (nombres agrégés uniquement). */
export function cohortSummary(ctx: WhatIfContext) {
  const mine = ctx.current.total;
  const pos = cohortPosition(ctx.others, mine);
  const sorted = [...ctx.others, mine].sort((a, b) => b - a);
  const top3 = sorted[Math.min(2, sorted.length - 1)];
  return {
    ...pos,
    gapTop3: pos.rank <= 3 ? 0 : Math.max(0, top3 - mine),
    gapShortlist: ctx.shortlistTotals.length ? Math.max(0, Math.min(...ctx.shortlistTotals) - mine) : null,
  };
}

export type WhatIfResult = {
  score: number; delta: number; rankBefore: number; rankAfter: number; cohortSize: number;
  percentileAfter: number; trustBefore: number; trustAfter: number;
};

export function simulateWith(ctx: WhatIfContext, h: Hypothesis, catalog: CatalogCert[]): WhatIfResult {
  const after = scoreCandidate(ctx.rules, applyHypothesis(ctx.candidate, h, catalog, ctx.cfg.now), ctx.cfg);
  const before = cohortPosition(ctx.others, ctx.current.total);
  const pos = cohortPosition(ctx.others, after.total);
  return {
    score: after.total, delta: after.total - ctx.current.total, rankBefore: before.rank, rankAfter: pos.rank,
    cohortSize: pos.n, percentileAfter: pos.percentile,
    trustBefore: ctx.current.trust_score ?? 0, trustAfter: after.trust_score ?? 0,
  };
}

const CERT_COLS = "cert_id, name, issuer_id, category_id, default_tier, certification_issuers(name)";
type CertRow = { cert_id: string; name: string; issuer_id: string; category_id: string; default_tier: number; certification_issuers: { name: string } | null };
const toCatalog = (r: CertRow): CatalogCert => ({ ...r, issuer: r.certification_issuers?.name ?? null });

export async function simulateWhatIf(ctx: WhatIfContext, hyp: unknown, db: SupabaseClient): Promise<WhatIfResult> {
  const h = hypothesisSchema.parse(hyp);
  const { data } = h.certIds.length
    ? await db.from("certification_catalog").select(CERT_COLS).in("cert_id", h.certIds).eq("review_status", "validated")
    : { data: [] };
  return simulateWith(ctx, h, ((data ?? []) as unknown as CertRow[]).map(toCatalog));
}

export type Suggestion = {
  id: string; kind: "certification" | "project"; title: string; detail: string;
  hypothesis: Hypothesis; gain: number; rankAfter: number;
};

/** Pistes chiffrées, classées par gain : certifications ciblées du catalogue (tier 1 ou 2) et projet recommandé. */
export async function buildSuggestions(ctx: WhatIfContext, db: SupabaseClient, max = 5): Promise<Suggestion[]> {
  const L = (k: string) => ctx.rules.labels?.[k] ?? k;
  const out: Suggestion[] = [];
  const cats = ctx.rules.certifications.categories;
  if (cats.length) {
    const held = new Set(ctx.candidate.certifications.map((c) => c.cert_id).filter(Boolean));
    const { data } = await db.from("certification_catalog").select(CERT_COLS)
      .in("category_id", cats).lte("default_tier", 2).eq("status", "actif").eq("review_status", "validated")
      .order("default_tier").order("name").limit(80);
    const catalog = ((data ?? []) as unknown as CertRow[]).map(toCatalog).filter((c) => !held.has(c.cert_id));
    for (const c of cats.flatMap((cat) => catalog.filter((x) => x.category_id === cat).slice(0, 3))) {
      const h: Hypothesis = { certIds: [c.cert_id], projects: [] };
      const r = simulateWith(ctx, h, [c]);
      if (r.delta > 1e-9) {
        out.push({
          id: `cert:${c.cert_id}`, kind: "certification", title: `Obtenir « ${c.name} »`,
          detail: `${c.issuer ?? c.issuer_id} · niveau ${c.default_tier} · ${CATEGORY_LABELS[c.category_id] ?? c.category_id}`,
          hypothesis: h, gain: r.delta, rankAfter: r.rankAfter,
        });
      }
    }
  }
  const b = ctx.current.breakdown;
  const tools = b.filter((x) => (x.criterion === "required_tool" || x.criterion === "desired_tool") && x.points_obtained < x.points_possible).map((x) => x.key);
  const tasks = b.filter((x) => x.criterion === "task" && x.points_obtained < x.points_possible).map((x) => x.key);
  const h: Hypothesis = { certIds: [], projects: [{ skills: tools, tasks, github: true }] };
  const r = simulateWith(ctx, h, []);
  if (r.delta > 1e-9) {
    out.push({
      id: "project", kind: "project", title: "Réaliser un projet ciblé publié sur GitHub",
      detail: [
        "Dépôt public avec README, dossier tests/ et au moins 5 commits",
        tools.length ? `technologies : ${tools.map(L).join(", ")}` : null,
        tasks.length ? `tâches : ${tasks.map(L).join(", ")}` : null,
      ].filter(Boolean).join(" · "),
      hypothesis: h, gain: r.delta, rankAfter: r.rankAfter,
    });
  }
  return out.sort((x, y) => y.gain - x.gain || x.title.localeCompare(y.title)).slice(0, max);
}

/* ------------------------------ Phase 12 : simulation détaillée et retour post-résultats ------------------------------ */

type Cat = "projects" | "certifications" | "experiences";
const CATS: Cat[] = ["projects", "certifications", "experiences"];

export type CategoryImpact = { category: Cat; before: number; after: number; pointsBefore: number; pointsAfter: number; max: number };
export type MarginalGain = { key: string; label: string; gain: number };
export type DetailedWhatIf = WhatIfResult & {
  categories: CategoryImpact[]; adjustmentBefore: number; adjustmentAfter: number; marginal: MarginalGain[];
};

const contribution = (r: ScoreResult, rules: OfferRules, k: Cat) =>
  rules.weights[k] * (k === "projects" ? r.s_projects : k === "certifications" ? r.s_certifications : r.s_experiences);

/**
 * Simulation détaillée (lecture seule) : impact par catégorie, ajustement de stratégie, rang estimé
 * et gain marginal de chaque élément hypothétique pris seul (pour repérer le plus rentable).
 */
export function simulateDetailedWith(ctx: WhatIfContext, h: Hypothesis, catalog: CatalogCert[]): DetailedWhatIf {
  const base = simulateWith(ctx, h, catalog);
  const after = scoreCandidate(ctx.rules, applyHypothesis(ctx.candidate, h, catalog, ctx.cfg.now), ctx.cfg);
  const cur = ctx.current;
  const name = new Map(catalog.map((c) => [c.cert_id, c.name]));
  const elements: { key: string; label: string; h: Hypothesis }[] = [
    ...[...new Set(h.certIds)].filter((id) => name.has(id)).map((id) => ({ key: `cert:${id}`, label: name.get(id)!, h: { certIds: [id], projects: [] } })),
    ...h.projects.map((p, i) => ({ key: `project:${i}`, label: p.name || `Projet simulé ${i + 1}`, h: { certIds: [], projects: [p] } })),
  ];
  return {
    ...base,
    categories: CATS.map((k) => ({
      category: k, before: contribution(cur, ctx.rules, k), after: contribution(after, ctx.rules, k),
      pointsBefore: cur.points[k].obtained, pointsAfter: after.points[k].obtained, max: after.points[k].max,
    })),
    adjustmentBefore: cur.profile_adjustment ?? 0,
    adjustmentAfter: after.profile_adjustment ?? 0,
    marginal: elements.length > 1
      ? elements.map((e) => ({ key: e.key, label: e.label, gain: simulateWith(ctx, e.h, catalog).delta })).sort((a, b) => b.gain - a.gain || a.label.localeCompare(b.label))
      : elements.map((e) => ({ key: e.key, label: e.label, gain: base.delta })),
  };
}

export async function simulateDetailed(ctx: WhatIfContext, hyp: unknown, db: SupabaseClient): Promise<DetailedWhatIf> {
  const h = hypothesisSchema.parse(hyp);
  const { data } = h.certIds.length
    ? await db.from("certification_catalog").select(CERT_COLS).in("cert_id", h.certIds).eq("review_status", "validated")
    : { data: [] };
  return simulateDetailedWith(ctx, h, ((data ?? []) as unknown as CertRow[]).map(toCatalog));
}

export type PositionFeedback = { tone: "success" | "info" | "warning"; headline: string; detail: string; strengths: string[]; levers: string[] };

/** Message clair après résultat : positionnement, points forts et leviers concrets (aucune donnée d'autres candidats). */
export function positionFeedback(ctx: WhatIfContext, suggestions: Suggestion[] = []): PositionFeedback {
  const pos = cohortSummary(ctx);
  const r = ctx.current;
  const L = (k: string) => ctx.rules.labels?.[k] ?? k;
  const CAT_FR: Record<Cat, string> = { projects: "Projets", certifications: "Certifications", experiences: "Expériences" };
  const fmt = (n: number) => n.toFixed(1).replace(".", ",");

  const strengths = [
    ...CATS.filter((k) => ctx.rules.weights[k] > 0 && contribution(r, ctx.rules, k) / ctx.rules.weights[k] >= 0.7)
      .map((k) => `${CAT_FR[k]} : ${Math.round((100 * contribution(r, ctx.rules, k)) / ctx.rules.weights[k])} % des points de la catégorie`),
    ...r.breakdown
      .filter((b) => b.points_obtained > 0 && b.points_possible > 0 && (b.criterion === "required_tool" || b.criterion === "task" || b.criterion === "certification"))
      .sort((a, b) => b.points_obtained - a.points_obtained).slice(0, 3)
      .map((b) => (b.criterion === "certification" ? `Certification valorisée : ${b.key === b.reason ? b.key : b.reason.replace(/^\+[\d,]+ : /, "").split(" (")[0]}` : `${b.criterion === "task" ? "Tâche" : "Outil"} ${L(b.key)}${b.verified ? " prouvé" : ""}`)),
  ].slice(0, 4);

  const levers = suggestions.slice(0, 3).map((s) => `${s.title} : +${fmt(s.gain)} pts (rang estimé ${s.rankAfter}e sur ${pos.n})`);
  if ((r.trust_score ?? 0) < 50 && r.total > 0) levers.push("Ajoutez des preuves (dépôt public, démo déployée, attestation) pour renforcer votre indice de preuve.");

  const rankTxt = `${pos.rank}${pos.rank === 1 ? "er" : "e"} sur ${pos.n}`;
  if (ctx.status === "accepted") return { tone: "success", headline: `Candidature retenue · ${rankTxt}`, detail: "L'entreprise vous a admis. Surveillez vos emails pour la suite du processus.", strengths, levers };
  if (pos.rank <= 3) return { tone: "success", headline: `Vous êtes dans le trio de tête (${rankTxt})`, detail: ctx.status === "rejected" ? "La décision finale a été prise par l'entreprise, qui peut retenir d'autres éléments que le score." : "Votre profil fait partie des plus adaptés à cette offre.", strengths, levers };
  const gap = pos.gapShortlist ?? pos.gapTop3;
  const where = pos.percentile >= 75 ? "dans le premier quart" : pos.percentile >= 50 ? "au-dessus de la médiane" : "en dessous de la médiane";
  return {
    tone: pos.percentile >= 50 ? "info" : "warning",
    headline: `Vous êtes ${where} (${rankTxt})`,
    detail: gap > 0 ? `Il vous manque environ ${fmt(gap)} pts pour atteindre ${pos.gapShortlist !== null ? "le seuil de présélection" : "le top 3"}. Testez les leviers ci-dessous dans le simulateur.` : "Testez les leviers ci-dessous dans le simulateur.",
    strengths, levers,
  };
}

/** Hypothèse transmise par lien (« Tester dans le simulateur ») : base64url(JSON), validée par le schéma. */
export function encodeHypothesis(h: Hypothesis): string {
  return Buffer.from(JSON.stringify(h), "utf8").toString("base64url");
}
export function decodeHypothesis(s: string | null | undefined): Hypothesis | null {
  if (!s || s.length > 4000) return null;
  try {
    const r = hypothesisSchema.safeParse(JSON.parse(Buffer.from(s, "base64url").toString("utf8")));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}