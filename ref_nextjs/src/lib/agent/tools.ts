/**
 * Outils du Coach PFE (phase 13) : lecture seule, client Supabase authentifié de l'étudiant (RLS).
 * Aucune écriture en base. Seule exception encadrée : les totaux anonymes de la cohorte d'une candidature
 * (rang estimé) sont lus par le simulateur existant avec la clé service et ne sortent que sous forme de nombres.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { lostOnTotal } from "../feedback";
import { explainTrend, impactOnOffers, isRising, marketTrends, tierOf, trendCoverage, trendHypothesis, type TrendCoverage, type TrendItem, type TrendRadar } from "../market";
import { loadOfferContexts, toMarketOffers, type OfferContexts } from "../recommendations";
import type { BreakdownItem } from "../scoring/types";
import { buildRoleRecommendations, filterOffersForRole, type RoleRecommendations } from "../roles";
import type { RoleId } from "../roles-catalog";
import { hypothesisSchema, loadWhatIfContext, simulateDetailed, type CatalogCert, type Hypothesis, type WhatIfContext } from "../whatif";

export type ProfileSummary = {
  skills: { skill_id: string; label: string; proofTier: 1 | 2 | 3 | 4 }[];
  projects: { name: string; proofTier: 1 | 2 | 3 | 4; skills: number }[];
  certifications: { name: string; category_id: string | null; validated: boolean }[];
  experiences: number;
  experienceMonths: number;
  applications: { id: string; offerId: string; title: string; status: string }[];
};
export type TrendLever = TrendItem & { explanation: string; coverage: TrendCoverage; hypothesis: Hypothesis | null };
export type TrendsToolResult = { radar: Omit<TrendRadar, "items">; rising: TrendLever[]; stable: TrendLever[]; declining: TrendLever[] };
export type LostItem = { key: string; criterion: string; label: string; pts: number };
export type TopOffer = { id: string; title: string; company: string | null; total: number; applicationId: string | null; gained: { label: string; pts: number }[]; lost: LostItem[] };
export type SimulationToolResult = {
  mode: "application" | "offers"; offerTitle: string; applicationId: string | null;
  scoreBefore: number; scoreAfter: number; delta: number;
  rankBefore: number | null; rankAfter: number | null; cohortSize: number | null; offersImproved: number | null;
};

export interface AgentTools {
  getStudentProfileSummary(): Promise<ProfileSummary>;
  getMarketTrendsTool(): Promise<TrendsToolResult>;
  getTopMatchingOffersTool(limit?: number): Promise<TopOffer[]>;
  runWhatIfSimulationTool(h: Hypothesis, applicationId?: string | null): Promise<SimulationToolResult>;
  /** Phase 14 : recommandations ciblées sur le poste visé (présent si un poste est choisi). */
  getRoleRecommendationsTool?(lang?: "fr" | "en"): Promise<RoleRecommendations>;
  /** Poste ciblé par ces outils (filtre des offres du marché). */
  readonly role?: RoleId | null;
}

const memo = <T>(f: () => Promise<T>) => {
  let p: Promise<T> | null = null;
  return () => (p ??= f());
};
const SIGNALS: Record<string, string> = { public_link: "lien public", active_repo: "dépôt actif", role_specified: "rôle précisé" };

/** Libellé lisible d'un critère du détail de score. */
export function criterionLabel(b: BreakdownItem, labels: Record<string, string> = {}): string {
  if (b.criterion === "certification") return "Certifications de l'offre";
  if (b.criterion === "duration") return "Durée d'expérience pertinente";
  if (b.criterion === "reliability_signal") return `Signal ${SIGNALS[b.key] ?? b.key}`;
  if (b.criterion === "related_tool") return "Outils pertinents en plus";
  return labels[b.key] ?? b.key;
}

type CertRow = { cert_id: string; name: string; issuer_id: string; category_id: string; default_tier: number; certification_issuers: { name: string } | null };

export function createAgentTools(deps: { db: SupabaseClient; admin: SupabaseClient; studentId: string; role?: RoleId | null }): AgentTools {
  const { db, admin, studentId } = deps;
  const role = deps.role ?? null;
  const allContexts = memo<OfferContexts>(() => loadOfferContexts(db, studentId, { openOnly: true }));
  // Poste visé : les outils de marché et d'offres ne travaillent que sur les offres de ce poste (repli explicite).
  const contexts = memo<OfferContexts>(async () => {
    const ctx = await allContexts();
    return role ? { ...ctx, offers: filterOffersForRole(ctx.offers, role).offers } : ctx;
  });

  const profile = memo<ProfileSummary>(async () => {
    const [ctx, certs, apps] = await Promise.all([
      contexts(),
      db.from("student_certifications").select("raw_name, review_status, proposed_category_id, certification_catalog(name, category_id)").eq("student_id", studentId),
      db.from("applications").select("id, offer_id, status, created_at, pfe_offers(title)").eq("student_id", studentId).order("created_at", { ascending: false }).limit(20),
    ]);
    const c = ctx.candidate;
    const tiers = new Map<string, 1 | 2 | 3 | 4>();
    for (const p of c.projects) {
      for (const s of p.skills) {
        const t = tierOf(p, s);
        tiers.set(s.skill_id, Math.min(tiers.get(s.skill_id) ?? 4, t) as 1 | 2 | 3 | 4);
      }
    }
    const ids = [...tiers.keys()];
    const { data: sk } = ids.length ? await db.from("skills").select("skill_id, label").in("skill_id", ids) : { data: [] };
    const label = new Map((sk ?? []).map((x) => [x.skill_id, x.label]));
    type C = { raw_name: string; review_status: string; proposed_category_id: string | null; certification_catalog: { name: string; category_id: string } | null };
    return {
      skills: ids.map((id) => ({ skill_id: id, label: label.get(id) ?? id, proofTier: tiers.get(id)! })).sort((a, b) => a.proofTier - b.proofTier || a.label.localeCompare(b.label)),
      projects: c.projects.map((p) => ({ name: p.name, proofTier: p.proofTier ?? (p.publicRepo ? 1 : 4), skills: p.skills.length })),
      certifications: ((certs.data ?? []) as unknown as C[]).map((x) => ({
        name: x.certification_catalog?.name ?? x.raw_name, category_id: x.certification_catalog?.category_id ?? x.proposed_category_id,
        validated: x.review_status === "validated" && Boolean(x.certification_catalog),
      })),
      experiences: c.experiences.length,
      experienceMonths: c.experiences.reduce((s, e) => s + Math.max(0, e.months), 0),
      applications: (apps.data ?? []).map((a) => ({ id: a.id, offerId: a.offer_id, status: a.status, title: (a.pfe_offers as unknown as { title: string } | null)?.title ?? "Offre" })),
    };
  });

  const catalogFor = async (categories: string[], held: Set<string>) => {
    if (!categories.length) return new Map<string, CatalogCert>();
    const { data } = await db.from("certification_catalog").select("cert_id, name, issuer_id, category_id, default_tier, certification_issuers(name)")
      .in("category_id", categories).lte("default_tier", 2).eq("status", "actif").eq("review_status", "validated").order("default_tier").order("name").limit(300);
    const out = new Map<string, CatalogCert>();
    for (const r of (data ?? []) as unknown as CertRow[]) {
      if (!held.has(r.cert_id) && !out.has(r.category_id)) out.set(r.category_id, { ...r, issuer: r.certification_issuers?.name ?? null });
    }
    return out;
  };

  const trends = memo<TrendsToolResult>(async () => {
    const ctx = await contexts();
    const radar = marketTrends(toMarketOffers(ctx.offers));
    const held = new Set(ctx.candidate.certifications.map((c) => c.cert_id).filter((x): x is string => Boolean(x)));
    const certByCat = await catalogFor([...new Set(radar.items.filter((t) => t.kind === "certification").map((t) => t.key))], held);
    const enrich = (t: TrendItem): TrendLever => ({ ...t, explanation: explainTrend(t, radar), coverage: trendCoverage(t, ctx.candidate), hypothesis: trendHypothesis(t, certByCat) });
    const { items, ...meta } = radar;
    return {
      radar: meta,
      rising: items.filter(isRising).slice(0, 8).map(enrich),
      stable: items.filter((t) => t.status === "Priorité stable").slice(0, 6).map(enrich),
      declining: items.filter((t) => t.status === "En baisse").slice(0, 4).map(enrich),
    };
  });

  const topOffers = async (limit = 3): Promise<TopOffer[]> => {
    const [ctx, prof] = await Promise.all([contexts(), profile()]);
    const appBy = new Map(prof.applications.map((a) => [a.offerId, a.id]));
    return [...ctx.offers].sort((a, b) => b.result.total - a.result.total || a.title.localeCompare(b.title)).slice(0, Math.max(1, limit)).map((o) => {
      const r = o.result;
      const labels = o.rules.labels ?? {};
      const contribution = (b: BreakdownItem) => (r.points[b.category].max > 0 ? (b.points_obtained / r.points[b.category].max) * o.rules.weights[b.category] : 0);
      return {
        id: o.id, title: o.title, company: o.company, total: r.total, applicationId: appBy.get(o.id) ?? null,
        gained: r.breakdown.filter((b) => b.points_obtained > 0).map((b) => ({ label: criterionLabel(b, labels), pts: contribution(b) })).sort((a, b) => b.pts - a.pts).slice(0, 3),
        lost: r.breakdown.map((b) => ({ key: b.key, criterion: b.criterion, label: criterionLabel(b, labels), pts: lostOnTotal(b, r, o.rules) }))
          .filter((x) => x.pts > 1e-9).sort((a, b) => b.pts - a.pts || a.label.localeCompare(b.label)).slice(0, 4),
      };
    });
  };

  const wiCtx = new Map<string, Promise<WhatIfContext>>();
  const targetApplication = memo<string | null>(async () => {
    const apps = (await profile()).applications;
    return (apps.find((a) => a.status !== "accepted") ?? apps[0])?.id ?? null;
  });

  const roleReco = async (lang: "fr" | "en" = "fr"): Promise<RoleRecommendations> => {
    if (!role) throw new Error("Aucun poste ciblé.");
    const ctx = await allContexts();
    const held = ctx.candidate.certifications.map((c) => c.cert_id).filter((x): x is string => Boolean(x));
    const cats = [...new Set(filterOffersForRole(ctx.offers, role).offers.flatMap((o) => o.rules.certifications.categories))];
    const { data } = cats.length
      ? await db.from("certification_catalog").select("cert_id, name, issuer_id, category_id, default_tier, level, certification_issuers(name)")
        .in("category_id", cats).lte("default_tier", 2).eq("status", "actif").eq("review_status", "validated").order("default_tier").order("name").limit(300)
      : { data: [] };
    const catalog = ((data ?? []) as unknown as (CertRow & { level: string | null })[]).map((c) => ({ ...c, issuer: c.certification_issuers?.name ?? null }));
    return buildRoleRecommendations({
      role, lang, candidate: ctx.candidate, cfg: ctx.cfg, catalog, heldCertIds: held,
      offers: ctx.offers.map((o) => ({ ...toMarketOffers([o])[0], company: o.company, total: o.result.total })),
    });
  };

  return {
    role,
    getRoleRecommendationsTool: role ? roleReco : undefined,
    getStudentProfileSummary: profile,
    getMarketTrendsTool: trends,
    getTopMatchingOffersTool: topOffers,
    async runWhatIfSimulationTool(h, applicationId) {
      const hyp = hypothesisSchema.parse(h);
      const appId = applicationId ?? (await targetApplication());
      if (appId) {
        if (!wiCtx.has(appId)) wiCtx.set(appId, loadWhatIfContext(db, admin, studentId, appId));
        const c = await wiCtx.get(appId)!;
        const r = await simulateDetailed(c, hyp, db);
        const title = (await profile()).applications.find((a) => a.id === appId)?.title ?? "votre candidature";
        return { mode: "application", offerTitle: title, applicationId: appId, scoreBefore: c.current.total, scoreAfter: r.score, delta: r.delta, rankBefore: r.rankBefore, rankAfter: r.rankAfter, cohortSize: r.cohortSize, offersImproved: null };
      }
      // Sans candidature : gain mesuré sur l'offre ouverte la plus compatible (aucune donnée d'autres candidats).
      const ctx = await contexts();
      const { data } = hyp.certIds.length
        ? await db.from("certification_catalog").select("cert_id, name, issuer_id, category_id, default_tier").in("cert_id", hyp.certIds).eq("review_status", "validated")
        : { data: [] };
      const catalog = ((data ?? []) as Omit<CatalogCert, "issuer">[]).map((c) => ({ ...c, issuer: null }));
      const best = [...ctx.offers].sort((a, b) => b.result.total - a.result.total)[0];
      if (!best) return { mode: "offers", offerTitle: "aucune offre ouverte", applicationId: null, scoreBefore: 0, scoreAfter: 0, delta: 0, rankBefore: null, rankAfter: null, cohortSize: null, offersImproved: 0 };
      const one = impactOnOffers(toMarketOffers([best]), ctx.candidate, ctx.cfg, hyp, catalog);
      const all = impactOnOffers(toMarketOffers(ctx.offers), ctx.candidate, ctx.cfg, hyp, catalog);
      return { mode: "offers", offerTitle: best.title, applicationId: null, scoreBefore: best.result.total, scoreAfter: best.result.total + one.avgGain, delta: one.avgGain, rankBefore: null, rankAfter: null, cohortSize: null, offersImproved: all.offersImproved };
    },
  };
}
