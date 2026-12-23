/**
 * Recommandations et retours (section 11), construits par règles à partir du détail du score.
 * Fonctions pures. Le LLM pourrait seulement reformuler (non utilisé ici).
 */
import type { BreakdownItem, OfferRules, ScoreResult } from "./scoring/types";

type Cat = "projects" | "certifications" | "experiences";
const WEIGHT_KEY: Record<Cat, keyof OfferRules["weights"]> = { projects: "projects", certifications: "certifications", experiences: "experiences" };

/* ------------------------------ 11.1 : candidat ------------------------------ */

export type KeySkill = { key: string; label: string; ok: boolean; required: boolean };

/** Compétences clés de l'offre avec ✓/✗, outils indispensables d'abord. */
export function keySkills(result: ScoreResult, rules: OfferRules, max = 6): KeySkill[] {
  const label = (k: string) => rules.labels?.[k] ?? k;
  return result.breakdown
    .filter((b) => b.criterion === "required_tool" || b.criterion === "desired_tool")
    .sort((a, b) => (a.criterion === b.criterion ? 0 : a.criterion === "required_tool" ? -1 : 1))
    .slice(0, max)
    .map((b) => ({ key: b.key, label: label(b.key), ok: b.points_obtained > 0, required: b.criterion === "required_tool" }));
}

/** Points du score total (sur 100) perdus par un critère : (possibles − obtenus) / max catégorie × poids. */
export function lostOnTotal(item: Pick<BreakdownItem, "category" | "points_possible" | "points_obtained">, result: ScoreResult, rules: OfferRules): number {
  const max = result.points[item.category].max;
  if (max <= 0) return 0;
  return (Math.max(0, item.points_possible - item.points_obtained) / max) * rules.weights[WEIGHT_KEY[item.category]];
}

export type Tip = { lost: number; text: string; criterion: string; key: string };
export type CertSuggestion = { name: string; category_id: string; tier: number };

export const MAX_TIPS = 5;

/**
 * Page « Pourquoi ? » : critères non remplis classés par points perdus, transformés en pistes concrètes.
 * Au plus MAX_TIPS pistes. Les certifications à viser viennent du catalogue (tier 1 ou 2, non détenues).
 */
export function improvementTips(result: ScoreResult, rules: OfferRules, certSuggestions: CertSuggestion[], max = MAX_TIPS): Tip[] {
  const L = (k: string) => rules.labels?.[k] ?? k;
  const tips: Tip[] = [];
  const SIGNALS: Record<string, string> = {
    public_link: "Publier au moins un projet dans un dépôt GitHub public",
    active_repo: "Maintenir un dépôt actif (au moins 5 commits, dernier push de moins de 6 mois)",
    role_specified: "Préciser votre rôle dans un projet d'équipe (au moins 20 caractères)",
  };
  for (const b of result.breakdown) {
    if (b.category === "certifications") continue;
    const lost = lostOnTotal(b, result, rules);
    if (lost <= 0) continue;
    const partial = b.points_obtained > 0;
    let text = "";
    switch (b.criterion) {
      case "required_tool":
      case "desired_tool":
        text = partial ? `Prouver ${L(b.key)} dans un dépôt public (aujourd'hui seulement déclaré)` : `Acquérir ${L(b.key)} et l'utiliser dans un projet`;
        break;
      case "task": text = `Réaliser la tâche ${L(b.key)} dans un projet`; break;
      case "reliability_signal": text = SIGNALS[b.key] ?? b.key; break;
      case "mission": text = `Viser une expérience avec la mission ${L(b.key)}`; break;
      case "duration": text = "Allonger l'expérience pertinente (stage, projet académique, freelance)"; break;
      case "position_type": text = `Viser une expérience de type ${b.key}`; break;
      case "sector": text = `Viser une expérience dans le secteur ${b.key}`; break;
      default: text = b.reason;
    }
    tips.push({ lost, text, criterion: b.criterion, key: b.key });
  }

  // Certifications : écart au plafond, une piste par catégorie de l'offre.
  const c = result.points.certifications;
  if (c.max > 0 && c.obtained < c.max) {
    const lost = ((c.max - c.obtained) / c.max) * rules.weights.certifications;
    for (const cat of rules.certifications.categories) {
      const names = certSuggestions.filter((s) => s.category_id === cat).sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name)).slice(0, 3);
      if (!names.length) continue;
      tips.push({
        lost: lost / rules.certifications.categories.length,
        text: `Obtenir une certification de niveau ${names[0].tier} (ex. ${names.map((n) => n.name).join(", ")})`,
        criterion: "certification", key: cat,
      });
    }
  }
  return tips.sort((a, b) => b.lost - a.lost || a.text.localeCompare(b.text)).slice(0, max);
}

/* ------------------------------ 11.2 : entreprise ------------------------------ */

export const INSIGHTS = { minSample: 5, rareBelow: 0.1, commonAbove: 0.9, highWeight: 30, zeroShare: 0.9 } as const;

export type Insight = { kind: "rare_required" | "not_discriminant" | "revise_weight"; key: string; text: string; share: number };

export function companyInsights(
  candidates: { breakdown: BreakdownItem[]; s: Record<Cat, number> }[],
  rules: OfferRules,
  t = INSIGHTS,
): { insights: Insight[]; histogram: number[]; sample: number } {
  const n = candidates.length;
  const histogram = Array.from({ length: 10 }, () => 0);
  for (const c of candidates) {
    const total = rules.weights.projects * c.s.projects + rules.weights.certifications * c.s.certifications + rules.weights.experiences * c.s.experiences;
    histogram[Math.min(9, Math.floor(Math.max(0, total) / 10))]++;
  }
  if (n < t.minSample) return { insights: [], histogram, sample: n };

  const L = (k: string) => rules.labels?.[k] ?? k;
  const insights: Insight[] = [];
  const keys = new Map<string, { criterion: string; key: string; met: number }>();
  for (const c of candidates) {
    for (const b of c.breakdown) {
      if (b.category === "certifications" || b.criterion === "related_tool") continue;
      const id = `${b.criterion}|${b.key}`;
      const e = keys.get(id) ?? { criterion: b.criterion, key: b.key, met: 0 };
      if (b.points_obtained > 0) e.met++;
      keys.set(id, e);
    }
  }
  for (const e of keys.values()) {
    const share = e.met / n;
    if (e.criterion === "required_tool" && share < t.rareBelow) {
      insights.push({ kind: "rare_required", key: e.key, share, text: `Critère très rare : ${L(e.key)} (${Math.round(share * 100)} % des candidats). Envisagez de le passer en souhaitable.` });
    } else if (share > t.commonAbove) {
      insights.push({ kind: "not_discriminant", key: e.key, share, text: `Critère peu discriminant : ${L(e.key)} est rempli par ${Math.round(share * 100)} % des candidats.` });
    }
  }
  const CAT: Record<Cat, string> = { projects: "Projets", certifications: "Certifications", experiences: "Expériences" };
  for (const cat of Object.keys(CAT) as Cat[]) {
    const w = rules.weights[WEIGHT_KEY[cat]];
    const zero = candidates.filter((c) => c.s[cat] === 0).length / n;
    if (w >= t.highWeight && zero >= t.zeroShare) {
      insights.push({ kind: "revise_weight", key: cat, share: zero, text: `${CAT[cat]} pèse ${w} % mais ${Math.round(zero * 100)} % des candidats y ont 0 : révisez la pondération.` });
    }
  }
  return { insights, histogram, sample: n };
}
