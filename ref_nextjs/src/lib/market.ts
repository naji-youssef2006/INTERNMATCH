/**
 * Recommandations « priorités du marché » (phase 12) : certifications et idées de projets.
 * Analyse pure et déterministe des offres publiées (règles des RH) et des écarts du profil de l'étudiant.
 * L'impact est mesuré avec le moteur de score réel sur les offres ouvertes (aucune donnée d'autres candidats).
 */
import { scoreCandidate } from "./scoring/engine";
import type { Candidate, CandidateProject, OfferRules, ScoringConfig } from "./scoring/types";
import { applyHypothesis, type CatalogCert, type Hypothesis } from "./whatif";
import { CATEGORY_LABELS } from "./certifications/labels";

export type MarketOffer = {
  id: string; title: string; domain: string | null; profile_mode: string | null; rules: OfferRules;
  /** Date de publication (phase 13, radar des tendances). */
  publishedAt?: string | null;
};

export type SkillDemand = { skill_id: string; label: string; offers: number; share: number; requiredIn: number; weight: number };
export type CategoryDemand = { category_id: string; offers: number; share: number; weight: number };
export type TaskDemand = { task_id: string; label: string; offers: number; weight: number };
export type MarketDemand = { totalOffers: number; skills: SkillDemand[]; certCategories: CategoryDemand[]; tasks: TaskDemand[]; specialistOffers: number };

/**
 * Demande du marché. Poids d'un élément = Σ sur les offres de (pondération de la catégorie × part des points
 * de la catégorie que l'élément représente) : c'est exactement le nombre de points sur 100 qu'il peut rapporter.
 */
export function marketDemand(offers: MarketOffer[]): MarketDemand {
  const skills = new Map<string, SkillDemand>();
  const cats = new Map<string, CategoryDemand>();
  const tasks = new Map<string, TaskDemand>();
  for (const o of offers) {
    const p = o.rules.projects;
    const max = [...p.requiredTools, ...p.desiredTools, ...p.tasks, ...p.reliability].reduce((s, r) => s + r.points, 0);
    const wp = o.rules.weights.projects;
    const L = (k: string) => o.rules.labels?.[k] ?? k;
    const seen = new Set<string>();
    for (const [list, required] of [[p.requiredTools, true], [p.desiredTools, false]] as const) {
      for (const r of list) {
        const e = skills.get(r.skill_id) ?? { skill_id: r.skill_id, label: L(r.skill_id), offers: 0, share: 0, requiredIn: 0, weight: 0 };
        if (!seen.has(r.skill_id)) { e.offers++; seen.add(r.skill_id); }
        if (required) e.requiredIn++;
        e.weight += max > 0 ? (wp * r.points) / max : 0;
        skills.set(r.skill_id, e);
      }
    }
    for (const t of p.tasks) {
      const e = tasks.get(t.task_id) ?? { task_id: t.task_id, label: L(t.task_id), offers: 0, weight: 0 };
      e.offers++;
      e.weight += max > 0 ? (wp * t.points) / max : 0;
      tasks.set(t.task_id, e);
    }
    const c = o.rules.certifications.categories;
    for (const cat of c) {
      const e = cats.get(cat) ?? { category_id: cat, offers: 0, share: 0, weight: 0 };
      e.offers++;
      e.weight += o.rules.weights.certifications / c.length;
      cats.set(cat, e);
    }
  }
  const n = offers.length || 1;
  const byWeight = <T extends { weight: number; offers: number }>(a: T, b: T) => b.weight - a.weight || b.offers - a.offers;
  return {
    totalOffers: offers.length,
    skills: [...skills.values()].map((s) => ({ ...s, share: s.offers / n })).sort((a, b) => byWeight(a, b) || a.label.localeCompare(b.label)),
    certCategories: [...cats.values()].map((c) => ({ ...c, share: c.offers / n })).sort((a, b) => byWeight(a, b) || a.category_id.localeCompare(b.category_id)),
    tasks: [...tasks.values()].sort((a, b) => byWeight(a, b) || a.label.localeCompare(b.label)),
    specialistOffers: offers.filter((o) => o.profile_mode === "specialist").length,
  };
}

/** Gain moyen (points sur 100) d'une hypothèse sur les offres, et nombre d'offres où elle fait gagner des points. */
export function impactOnOffers(offers: MarketOffer[], candidate: Candidate, cfg: ScoringConfig, h: Hypothesis, catalog: CatalogCert[]) {
  if (!offers.length) return { avgGain: 0, maxGain: 0, offersImproved: 0 };
  const after = applyHypothesis(candidate, h, catalog, cfg.now);
  let sum = 0;
  let max = 0;
  let improved = 0;
  for (const o of offers) {
    const g = scoreCandidate(o.rules, after, cfg).total - scoreCandidate(o.rules, candidate, cfg).total;
    sum += g;
    max = Math.max(max, g);
    if (g > 1e-9) improved++;
  }
  return { avgGain: sum / offers.length, maxGain: max, offersImproved: improved };
}

const LEVEL_EFFORT: Record<string, { score: number; label: string }> = {
  fondamental: { score: 1, label: "faible (niveau fondamental, quelques semaines)" },
  associate: { score: 2, label: "moyen (niveau associate, 1 à 2 mois)" },
  specialite: { score: 3, label: "élevé (spécialité)" },
  professionnel: { score: 3, label: "élevé (niveau professionnel)" },
  expert: { score: 4, label: "très élevé (niveau expert)" },
};

export type CertRecommendation = {
  kind: "certification"; id: string; cert: CatalogCert & { level: string | null }; demand: CategoryDemand;
  avgGain: number; maxGain: number; offersImproved: number; effort: string; priority: number; why: string[]; hypothesis: Hypothesis;
};
export type ProjectIdea = {
  kind: "project"; id: string; domain: string | null; title: string; scope: string; deliverables: string[];
  skills: { skill_id: string; label: string }[]; tasks: { task_id: string; label: string }[];
  avgGain: number; maxGain: number; offersImproved: number; effort: string; priority: number; why: string[]; hypothesis: Hypothesis;
};

const IDEAS: Record<string, { title: string; scope: string }> = {
  data: { title: "Pipeline de données de bout en bout", scope: "Ingestion d'un jeu de données public marocain (ex. open data), transformation, contrôle qualité et entrepôt interrogeable, orchestré et planifié." },
  ai_ml: { title: "Modèle de prévision mis en production", scope: "Préparation des données, entraînement et évaluation d'un modèle, puis API d'inférence avec suivi des performances." },
  software_development: { title: "Application web de gestion complète", scope: "Application métier avec authentification, API documentée, base de données relationnelle et interface responsive." },
  devops_platform: { title: "Plateforme de déploiement automatisée", scope: "Conteneurisation d'une application, pipeline CI/CD, infrastructure déclarative et supervision." },
  cloud: { title: "Architecture cloud sans serveur", scope: "Application déployée sur un fournisseur cloud avec stockage, fonctions, gestion des accès et maîtrise des coûts." },
  cybersecurity: { title: "Audit et durcissement d'une application", scope: "Analyse de vulnérabilités d'une application de test, correctifs, journalisation et rapport de sécurité." },
  networks_telecom: { title: "Maquette réseau d'entreprise", scope: "Conception d'un réseau multi-sites (VLAN, routage, sécurité) simulé et documenté, avec scripts d'automatisation." },
  systems_infrastructure: { title: "Infrastructure serveur supervisée", scope: "Mise en place de serveurs Linux, sauvegardes, automatisation et tableau de bord de supervision." },
  business_systems: { title: "Intégration d'un ERP / CRM", scope: "Paramétrage d'un module métier, flux de données avec une application externe et rapports." },
  it_management_governance: { title: "Pilotage d'un projet IT", scope: "Cadrage, planning, suivi des risques et tableau de bord d'un projet réel ou associatif." },
};
const DEFAULT_IDEA = { title: "Projet technique ciblé", scope: "Projet qui met en œuvre les compétences les plus demandées par les offres." };

/**
 * Priorité = gain moyen × (1 + part des offres améliorées) / effort : on privilégie ce qui rapporte
 * le plus de points sur le plus d'offres, pour le moindre effort.
 */
export function buildMarketRecommendations(input: {
  offers: MarketOffer[]; candidate: Candidate; cfg: ScoringConfig;
  catalog: (CatalogCert & { level: string | null })[]; heldCertIds: string[]; maxCerts?: number; maxProjects?: number;
}): { demand: MarketDemand; certifications: CertRecommendation[]; projects: ProjectIdea[] } {
  const { offers, candidate, cfg } = input;
  const demand = marketDemand(offers);
  const fmt = (n: number) => n.toFixed(1).replace(".", ",");
  const pct = (x: number) => `${Math.round(x * 100)} %`;
  const held = new Set(input.heldCertIds);

  // Certifications : meilleures du catalogue dans les catégories demandées, non détenues.
  const catDemand = new Map(demand.certCategories.map((c) => [c.category_id, c]));
  const certs: CertRecommendation[] = [];
  for (const c of input.catalog) {
    const d = catDemand.get(c.category_id);
    if (!d || held.has(c.cert_id) || c.default_tier > 2) continue;
    const h: Hypothesis = { certIds: [c.cert_id], projects: [] };
    const imp = impactOnOffers(offers, candidate, cfg, h, [c]);
    if (imp.avgGain <= 1e-9) continue;
    const eff = LEVEL_EFFORT[c.level ?? ""] ?? { score: 2, label: "moyen" };
    certs.push({
      kind: "certification", id: `cert:${c.cert_id}`, cert: c, demand: d, ...imp, effort: eff.label,
      priority: (imp.avgGain * (1 + imp.offersImproved / offers.length)) / eff.score,
      why: [
        `Demande du marché : catégorie « ${CATEGORY_LABELS[c.category_id] ?? c.category_id} » valorisée dans ${d.offers} offre(s) sur ${demand.totalOffers} (${pct(d.share)}).`,
        `Impact estimé avec le moteur de score : +${fmt(imp.avgGain)} pts en moyenne, jusqu'à +${fmt(imp.maxGain)} pts, ${imp.offersImproved} offre(s) améliorée(s).`,
        `Niveau de points ${c.default_tier} chez ${c.issuer ?? c.issuer_id} · effort ${eff.label}.`,
      ],
      hypothesis: h,
    });
  }
  certs.sort((a, b) => b.priority - a.priority || a.cert.name.localeCompare(b.cert.name));
  // Diversité : au plus 2 recommandations par catégorie.
  const perCat = new Map<string, number>();
  const certOut = certs.filter((r) => {
    const n = perCat.get(r.cert.category_id) ?? 0;
    perCat.set(r.cert.category_id, n + 1);
    return n < 2;
  }).slice(0, input.maxCerts ?? 6);

  // Idées de projets : par domaine d'offres, compétences demandées encore non prouvées par l'étudiant.
  const proven = new Set(candidate.projects.flatMap((p) => p.skills.filter((s) => s.evidence === "proven").map((s) => s.skill_id)));
  const doneTasks = new Set(candidate.projects.flatMap((p) => p.tasks.map((t) => t.task_id)));
  const byDomain = new Map<string, MarketOffer[]>();
  for (const o of offers) byDomain.set(o.domain ?? "", [...(byDomain.get(o.domain ?? "") ?? []), o]);
  const ideas: ProjectIdea[] = [];
  for (const [domain, list] of byDomain) {
    const d = marketDemand(list);
    const skills = d.skills.filter((s) => !proven.has(s.skill_id)).slice(0, 5);
    const tasks = d.tasks.filter((t) => !doneTasks.has(t.task_id)).slice(0, 3);
    if (!skills.length && !tasks.length) continue;
    const h: Hypothesis = { certIds: [], projects: [{ name: (IDEAS[domain] ?? DEFAULT_IDEA).title, kind: domain || undefined, skills: skills.map((s) => s.skill_id), tasks: tasks.map((t) => t.task_id), github: true, proofTier: 1 }] };
    const imp = impactOnOffers(offers, candidate, cfg, h, []);
    if (imp.avgGain <= 1e-9) continue;
    const effortScore = 1 + Math.ceil(skills.length / 2);
    const tpl = IDEAS[domain] ?? DEFAULT_IDEA;
    const top = skills.slice(0, 3).map((s) => `${s.label} (${s.offers}/${demand.totalOffers} offres${s.requiredIn ? `, indispensable ${s.requiredIn} fois` : ""})`);
    ideas.push({
      kind: "project", id: `project:${domain || "general"}`, domain: domain || null, title: tpl.title, scope: tpl.scope,
      deliverables: [
        "Dépôt GitHub public avec README (objectif, architecture, lancement)",
        "Dossier tests/ et intégration continue",
        "Démo déployée ou vidéo de démonstration",
        "Au moins 5 commits réguliers (signal « dépôt actif »)",
      ],
      skills: skills.map((s) => ({ skill_id: s.skill_id, label: s.label })), tasks: tasks.map((t) => ({ task_id: t.task_id, label: t.label })),
      ...imp, effort: effortScore <= 2 ? "faible à moyen (2 à 4 semaines)" : effortScore <= 3 ? "moyen (4 à 6 semaines)" : "élevé (6 semaines et plus)",
      priority: (imp.avgGain * (1 + imp.offersImproved / offers.length)) / effortScore,
      why: [
        `Domaine ${domain ? `« ${CATEGORY_LABELS[domain] ?? domain} »` : "transverse"} : ${list.length} offre(s) publiée(s).`,
        top.length ? `Compétences les plus demandées que vous n'avez pas encore prouvées : ${top.join(", ")}.` : "Tâches attendues par les recruteurs, absentes de vos projets.",
        `Impact estimé avec preuve GitHub : +${fmt(imp.avgGain)} pts en moyenne, jusqu'à +${fmt(imp.maxGain)} pts, ${imp.offersImproved} offre(s) améliorée(s).`,
      ],
      hypothesis: h,
    });
  }
  ideas.sort((a, b) => b.priority - a.priority || a.title.localeCompare(b.title));
  return { demand, certifications: certOut, projects: ideas.slice(0, input.maxProjects ?? 4) };
}

/* ------------------------------ Phase 13 : radar des tendances montantes ------------------------------ */

export type TrendKind = "skill" | "task" | "certification" | "proof";
export type TrendStatus = "En forte hausse" | "Émergent" | "Priorité stable" | "En baisse";

/**
 * Seuils nommés. L'historique n'est exploité qu'à partir de 4 offres aux dates distinctes ; le poids moyen
 * n'est publié qu'à partir de 3 offres concernées (jamais la pondération confidentielle d'une seule entreprise).
 */
export const TREND_PARAMS = { strongDeltaPts: 15, strongGrowth: 1.5, declineDeltaPts: -15, minOffersForHistory: 4, minSampleForWeight: 3 } as const;
const STATUS_RANK: Record<TrendStatus, number> = { "En forte hausse": 0, "Émergent": 1, "Priorité stable": 2, "En baisse": 3 };
export const PROOF_SIGNAL_LABELS: Record<string, string> = {
  public_link: "Dépôt public vérifié (preuve niveau 1)", active_repo: "Dépôt actif (commits réguliers)", role_specified: "Rôle précisé dans un projet d'équipe",
};

export type TrendItem = {
  kind: TrendKind; key: string; label: string; offers: number;
  /** Part des offres (toutes), des offres récentes (pondérée par récence) et des offres plus anciennes. */
  currentShare: number; recentShare: number; previousShare: number;
  /** Écart récent − ancien en points de pourcentage ; facteur de croissance (null si aucune base ancienne). */
  deltaPts: number; growth: number | null;
  /** Poids moyen dans le score (points sur 100) des offres qui le demandent ; null sous l'échantillon minimal. */
  avgWeight: number | null;
  status: TrendStatus;
};
export type TrendRadar = { totalOffers: number; recentOffers: number; previousOffers: number; history: boolean; items: TrendItem[] };

type Element = { kind: TrendKind; key: string; label: string; weight: number };

/** Éléments demandés par une offre et leur poids réel : points sur 100 qu'ils peuvent rapporter (règles du RH). */
export function offerElements(o: MarketOffer): Element[] {
  const out = new Map<string, Element>();
  const add = (kind: TrendKind, key: string, label: string, weight: number) => {
    const id = `${kind}:${key}`;
    const e = out.get(id);
    if (e) e.weight += weight;
    else out.set(id, { kind, key, label, weight });
  };
  const p = o.rules.projects;
  const max = [...p.requiredTools, ...p.desiredTools, ...p.tasks, ...p.reliability].reduce((s, r) => s + r.points, 0);
  const part = (pts: number) => (max > 0 ? (o.rules.weights.projects * pts) / max : 0);
  const L = (k: string) => o.rules.labels?.[k] ?? k;
  for (const r of [...p.requiredTools, ...p.desiredTools]) add("skill", r.skill_id, L(r.skill_id), part(r.points));
  for (const t of p.tasks) add("task", t.task_id, L(t.task_id), part(t.points));
  for (const s of p.reliability) add("proof", s.signal, PROOF_SIGNAL_LABELS[s.signal] ?? s.signal, part(s.points));
  const cats = o.rules.certifications.categories;
  for (const c of cats) add("certification", c, CATEGORY_LABELS[c] ?? c, o.rules.weights.certifications / cats.length);
  return [...out.values()];
}

const timeOf = (o: MarketOffer) => {
  const t = o.publishedAt ? Date.parse(o.publishedAt) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/**
 * Radar : moitié la plus récente des offres (pondérée par récence : 2 pour la plus récente, 1 pour la plus ancienne
 * de la moitié) comparée à la moitié la plus ancienne. Déterministe (tri par date puis identifiant), sans division par zéro.
 * Historique insuffisant (moins de 4 offres ou dates identiques) : tout est « Priorité stable », écart 0.
 */
export function marketTrends(offers: MarketOffer[], params = TREND_PARAMS): TrendRadar {
  const sorted = [...offers].sort((a, b) => timeOf(b) - timeOf(a) || a.id.localeCompare(b.id));
  const n = sorted.length;
  const history = n >= params.minOffersForHistory && new Set(sorted.map(timeOf)).size >= 2;
  const m = history ? Math.ceil(n / 2) : n;
  const previousCount = n - m;
  const w = (j: number) => (m <= 1 ? 1 : 2 - j / (m - 1));
  let wSum = 0;
  for (let j = 0; j < m; j++) wSum += w(j);

  const acc = new Map<string, { e: Element; offers: number; weightSum: number; recentW: number; prev: number }>();
  sorted.forEach((o, idx) => {
    for (const e of offerElements(o)) {
      const id = `${e.kind}:${e.key}`;
      const a = acc.get(id) ?? { e, offers: 0, weightSum: 0, recentW: 0, prev: 0 };
      a.offers++;
      a.weightSum += e.weight;
      if (idx < m) a.recentW += w(idx);
      else a.prev++;
      acc.set(id, a);
    }
  });

  const items: TrendItem[] = [...acc.values()].map((a) => {
    const recentShare = wSum > 0 ? a.recentW / wSum : 0;
    const previousShare = previousCount > 0 ? a.prev / previousCount : 0;
    const deltaPts = history ? 100 * (recentShare - previousShare) : 0;
    const growth = history && previousShare > 0 ? recentShare / previousShare : null;
    let status: TrendStatus = "Priorité stable";
    if (history) {
      if (previousShare === 0 && recentShare > 0) status = "Émergent";
      else if (deltaPts >= params.strongDeltaPts && (growth ?? 0) >= params.strongGrowth) status = "En forte hausse";
      else if (deltaPts <= params.declineDeltaPts) status = "En baisse";
    }
    return {
      kind: a.e.kind, key: a.e.key, label: a.e.label, offers: a.offers,
      currentShare: n > 0 ? a.offers / n : 0, recentShare, previousShare, deltaPts, growth,
      avgWeight: a.offers >= params.minSampleForWeight ? a.weightSum / a.offers : null, status,
    };
  }).sort((x, y) => STATUS_RANK[x.status] - STATUS_RANK[y.status] || y.deltaPts - x.deltaPts || y.currentShare - x.currentShare || `${x.kind}:${x.key}`.localeCompare(`${y.kind}:${y.key}`));

  return { totalOffers: n, recentOffers: m, previousOffers: previousCount, history, items };
}

export const isRising = (t: TrendItem) => t.status === "En forte hausse" || t.status === "Émergent";

/** Signal chiffré en français, ex. « Demandé dans 50 % des offres récentes contre 18 % auparavant… ». */
export function explainTrend(t: TrendItem, r: Pick<TrendRadar, "history" | "totalOffers">, lang: "fr" | "en" = "fr"): string {
  if (lang === "en") return explainTrendEn(t, r);
  const pct = (x: number) => `${Math.round(x * 100)} %`;
  const f1 = (x: number) => x.toFixed(1).replace(".", ",");
  const weight = t.avgWeight !== null ? `, avec un poids moyen de ${f1(t.avgWeight)} % du score` : "";
  if (!r.history) return `Demandé dans ${pct(t.currentShare)} des ${r.totalOffers} offre(s) ouverte(s)${weight} (historique insuffisant pour mesurer une progression).`;
  if (t.status === "Émergent") return `Nouveau : absent des offres plus anciennes, demandé dans ${pct(t.recentShare)} des offres récentes${weight}.`;
  const g = t.growth !== null && Math.abs(t.growth - 1) > 1e-9 ? `, ×${f1(t.growth)}` : "";
  return `Demandé dans ${pct(t.recentShare)} des offres récentes contre ${pct(t.previousShare)} auparavant (${t.deltaPts >= 0 ? "+" : ""}${Math.round(t.deltaPts)} points${g})${weight}.`;
}

function explainTrendEn(t: TrendItem, r: Pick<TrendRadar, "history" | "totalOffers">): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const weight = t.avgWeight !== null ? `, with an average weight of ${t.avgWeight.toFixed(1)}% of the score` : "";
  if (!r.history) return `Requested in ${pct(t.currentShare)} of the ${r.totalOffers} open offer(s)${weight} (not enough history to measure a trend).`;
  if (t.status === "Émergent") return `New: absent from older offers, requested in ${pct(t.recentShare)} of recent offers${weight}.`;
  const g = t.growth !== null && Math.abs(t.growth - 1) > 1e-9 ? `, ×${t.growth.toFixed(1)}` : "";
  return `Requested in ${pct(t.recentShare)} of recent offers vs ${pct(t.previousShare)} before (${t.deltaPts >= 0 ? "+" : ""}${Math.round(t.deltaPts)} points${g})${weight}.`;
}

export const TREND_STATUS_EN: Record<TrendStatus, string> = { "En forte hausse": "Rising fast", "Émergent": "Emerging", "Priorité stable": "Stable priority", "En baisse": "Declining" };

/** Libellé de couverture dans la langue demandée. */
export function coverageText(c: TrendCoverage, lang: "fr" | "en", kind?: TrendKind): string {
  if (lang === "fr") return c.text;
  if (!c.has) return "Missing lever";
  if (kind === "certification") return /attente/.test(c.text) ? "Certification pending validation" : "Certification held";
  if (c.proofTier === null || c.proofTier <= 2) return c.proofTier ? `Acquired (proof level ${c.proofTier})` : "Acquired";
  return `Acquired but weakly proven (level ${c.proofTier}): to strengthen`;
}

export type TrendCoverage = { has: boolean; proofTier: 1 | 2 | 3 | 4 | null; text: string };

/** Une preuve vérifiée sur la compétence elle-même (dépôt analysé) prime ; sinon le niveau de preuve du projet. */
export const tierOf = (p: CandidateProject, ev: { evidence: string }): 1 | 2 | 3 | 4 =>
  ev.evidence === "proven" ? 1 : p.proofTier ?? (ev.evidence === "link" ? 3 : 4);

/** L'étudiant possède-t-il déjà ce levier, et à quel niveau de preuve (1 = vérifié … 4 = déclaratif) ? */
export function trendCoverage(t: TrendItem, c: Candidate): TrendCoverage {
  const best = (tiers: (1 | 2 | 3 | 4)[]) => (tiers.length ? (Math.min(...tiers) as 1 | 2 | 3 | 4) : null);
  const describe = (tier: 1 | 2 | 3 | 4 | null): TrendCoverage =>
    tier === null ? { has: false, proofTier: null, text: "Levier manquant" }
      : { has: true, proofTier: tier, text: tier <= 2 ? `Acquis (preuve niveau ${tier})` : `Acquis mais peu prouvé (niveau ${tier}) : à renforcer` };
  if (t.kind === "skill") return describe(best(c.projects.flatMap((p) => p.skills.filter((s) => s.skill_id === t.key).map((s) => tierOf(p, s)))));
  if (t.kind === "task") return describe(best(c.projects.flatMap((p) => p.tasks.filter((s) => s.task_id === t.key).map((s) => tierOf(p, s)))));
  if (t.kind === "certification") {
    const held = c.certifications.filter((x) => x.category_id === t.key);
    if (!held.length) return { has: false, proofTier: null, text: "Levier manquant" };
    return { has: true, proofTier: null, text: held.some((x) => !x.pending) ? "Certification détenue" : "Certification en attente de validation" };
  }
  const ok = t.key === "public_link" ? c.projects.some((p) => p.publicRepo)
    : t.key === "active_repo" ? c.projects.some((p) => p.publicRepo && p.commits >= 5)
      : c.projects.some((p) => p.isTeam && (p.roleText?.trim().length ?? 0) >= 20);
  return ok ? { has: true, proofTier: 1, text: "Acquis" } : { has: false, proofTier: null, text: "Levier manquant" };
}

/** Hypothèse « Et si... ? » correspondant à une tendance (null si non simulable). */
export function trendHypothesis(t: TrendItem, certByCategory: Map<string, { cert_id: string }>): Hypothesis | null {
  const project = (name: string, skills: string[], tasks: string[]): Hypothesis =>
    ({ certIds: [], projects: [{ name, skills, tasks, github: true, proofTier: 1 }] });
  if (t.kind === "skill") return project(`Projet ${t.label}`, [t.key], []);
  if (t.kind === "task") return project(`Projet : ${t.label}`, [], [t.key]);
  if (t.kind === "certification") {
    const c = certByCategory.get(t.key);
    return c ? { certIds: [c.cert_id], projects: [] } : null;
  }
  if (t.key === "public_link" || t.key === "active_repo") return project("Projet publié sur GitHub", [], []);
  return null;
}

/** Positionnement d'une offre face aux tendances du marché (encart RH). */
export function offerVsTrends(own: MarketOffer, radar: TrendRadar, top = 8) {
  const mine = new Set(offerElements(own).map((e) => `${e.kind}:${e.key}`));
  const has = (t: TrendItem) => mine.has(`${t.kind}:${t.key}`);
  const rising = radar.items.filter(isRising).slice(0, top);
  const reference = rising.length ? rising : radar.items.filter((t) => t.status === "Priorité stable").slice(0, top);
  return {
    aligned: reference.filter(has),
    missingRising: rising.filter((t) => !has(t)),
    declining: radar.items.filter((t) => t.status === "En baisse" && has(t)),
    alignment: reference.length ? Math.round((100 * reference.filter(has).length) / reference.length) : null,
  };
}