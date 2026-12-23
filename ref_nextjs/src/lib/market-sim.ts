/**
 * Simulation « Et si... ? » sur tout le marché : mêmes calculs que le classement RH (scoreCandidate),
 * appliqués à chaque offre ouverte, avant et après l'ajout hypothétique. Pur et déterministe : aucune écriture.
 */
import { scoreCandidate } from "./scoring/engine";
import type { BreakdownItem, Candidate, OfferRules, ScoreResult, ScoringConfig } from "./scoring/types";
import { applyHypothesis, type CatalogCert, type Hypothesis } from "./whatif";

export type SimOffer = { id: string; title: string; company: string | null; rules: OfferRules };

/** Paliers de compétitivité (mêmes seuils que les badges de score des cartes d'offres). */
export const COMPETITIVE_TIERS = [
  { min: 70, fr: "Très compétitif", en: "Highly competitive" },
  { min: 40, fr: "Compétitif", en: "Competitive" },
  { min: 0, fr: "À renforcer", en: "Needs work" },
] as const;
/** 2 = très compétitif, 1 = compétitif, 0 = à renforcer. */
export const competitiveTier = (total: number): 0 | 1 | 2 => (total >= 70 ? 2 : total >= 40 ? 1 : 0);
export const tierLabel = (t: 0 | 1 | 2, lang: "fr" | "en" = "fr") => COMPETITIVE_TIERS[2 - t][lang];

export type CriterionGain = {
  category: BreakdownItem["category"]; criterion: string; key: string; label: string;
  pointsBefore: number; pointsAfter: number; pointsPossible: number;
  /** Contribution gagnée sur le score /100 (avant ajustement de stratégie). */
  gain: number; reason: string;
};
export type OfferImpact = {
  id: string; title: string; company: string | null;
  before: number; after: number; delta: number; tierBefore: 0 | 1 | 2; tierAfter: 0 | 1 | 2;
  criteria: CriterionGain[];
  /** Part du gain due à la stratégie de l'offre (profil polyvalent / spécialiste). */
  strategyDelta: number;
};
export type MarketSimResult = {
  totalOffers: number; offersImproved: number; tierUps: number;
  avgGain: number; maxGain: number; avgBefore: number; avgAfter: number;
  best: { id: string; title: string; delta: number } | null;
  offers: OfferImpact[];
};

const EPS = 1e-9;
const itemKey = (b: BreakdownItem) => `${b.category}|${b.criterion}|${b.key}`;
const contribution = (b: BreakdownItem, r: ScoreResult, rules: OfferRules) => {
  const max = r.points[b.category].max;
  return max > 0 ? (b.points_obtained / max) * rules.weights[b.category] : 0;
};
const LABELLED = new Set(["required_tool", "desired_tool", "task", "related_tool", "mission"]);

/** Critères exacts qui expliquent la hausse du score sur une offre. */
export function explainGain(rules: OfferRules, before: ScoreResult, after: ScoreResult): CriterionGain[] {
  const prev = new Map(before.breakdown.map((b) => [itemKey(b), b]));
  const out: CriterionGain[] = [];
  for (const b of after.breakdown) {
    const p = prev.get(itemKey(b));
    const pb = p?.points_obtained ?? 0;
    if (b.points_obtained <= pb + EPS) continue;
    const gain = contribution(b, after, rules) - (p ? contribution(p, before, rules) : 0);
    out.push({
      category: b.category, criterion: b.criterion, key: b.key,
      label: LABELLED.has(b.criterion) ? (rules.labels?.[b.key] ?? b.key) : b.reason,
      pointsBefore: pb, pointsAfter: b.points_obtained, pointsPossible: b.points_possible,
      gain, reason: b.reason,
    });
  }
  return out.sort((a, b) => b.gain - a.gain || a.label.localeCompare(b.label));
}

/** Impact d'une hypothèse sur chaque offre (avant/après, palier, critères) et synthèse sur le marché. */
export function simulateMarket(offers: SimOffer[], candidate: Candidate, cfg: ScoringConfig, h: Hypothesis, catalog: CatalogCert[]): MarketSimResult {
  const hyp = applyHypothesis(candidate, h, catalog, cfg.now);
  const impacts: OfferImpact[] = [];
  for (const o of offers) {
    let before: ScoreResult, after: ScoreResult;
    try {
      before = scoreCandidate(o.rules, candidate, cfg);
      after = scoreCandidate(o.rules, hyp, cfg);
    } catch {
      continue; // règles invalides : offre exclue du calcul (elle reste affichée sur la page Offres)
    }
    const delta = after.total - before.total;
    impacts.push({
      id: o.id, title: o.title, company: o.company,
      before: before.total, after: after.total, delta: Math.abs(delta) < EPS ? 0 : delta,
      tierBefore: competitiveTier(before.total), tierAfter: competitiveTier(after.total),
      criteria: explainGain(o.rules, before, after),
      strategyDelta: (after.profile_adjustment ?? 0) - (before.profile_adjustment ?? 0),
    });
  }
  impacts.sort((a, b) => b.delta - a.delta || b.after - a.after || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  const n = impacts.length;
  const sum = (f: (x: OfferImpact) => number) => impacts.reduce((s, x) => s + f(x), 0);
  const top = impacts[0];
  return {
    totalOffers: n,
    offersImproved: impacts.filter((x) => x.delta > EPS).length,
    tierUps: impacts.filter((x) => x.tierAfter > x.tierBefore).length,
    avgGain: n ? sum((x) => x.delta) / n : 0,
    maxGain: n ? Math.max(0, ...impacts.map((x) => x.delta)) : 0,
    avgBefore: n ? sum((x) => x.before) / n : 0,
    avgAfter: n ? sum((x) => x.after) / n : 0,
    best: top && top.delta > EPS ? { id: top.id, title: top.title, delta: top.delta } : null,
    offers: impacts,
  };
}

/** Hypothèse vide ? */
export const isEmptyHypothesis = (h: Hypothesis) => !h.certIds.length && !h.projects.some((p) => p.skills.length || p.tasks.length);
