/**
 * Outils RH de l'assistant (phase 14) : lecture seule, client Supabase du recruteur (RLS : ses offres et ses candidats).
 * Ne renvoie que des agrégats (aucun nom de candidat).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { companyInsights } from "../feedback";
import { loadRankedCandidates } from "../company/candidates";
import { loadOfferRules } from "../scoring/load";
import { explainTrend, marketTrends, offerVsTrends, TREND_STATUS_EN } from "../market";
import { loadMarketOffers } from "../recommendations";
import { timeLeft } from "../offers/time";

export type CompanyOfferSummary = {
  id: string; title: string; status: string; deadline: string | null; profileMode: string;
  applicants: number; accepted: number; avgScore: number | null; topScore: number | null; avgTrust: number | null;
  weights: { projects: number; certifications: number; experiences: number };
};
export type OfferHealth = {
  offerId: string; title: string; insights: string[]; alignment: number | null;
  missingRising: { label: string; status: string; explanation: string; explanationEn: string }[];
  declining: string[]; sample: number;
};
export interface CompanyTools {
  getMyOffersTool(): Promise<CompanyOfferSummary[]>;
  getOfferHealthTool(offerId: string): Promise<OfferHealth>;
}

export function createCompanyTools(deps: { db: SupabaseClient; companyId: string }): CompanyTools {
  const { db, companyId } = deps;
  let offersP: Promise<CompanyOfferSummary[]> | null = null;
  return {
    getMyOffersTool() {
      offersP ??= (async () => {
        const { data } = await db.from("pfe_offers").select("*").eq("company_id", companyId).order("created_at", { ascending: false }).limit(30);
        return Promise.all((data ?? []).map(async (o) => {
          const [rows, rules] = await Promise.all([loadRankedCandidates(db, o.id), loadOfferRules(db, o.id)]);
          const scores = rows.map((r) => r.score?.total).filter((x): x is number => typeof x === "number");
          const trusts = rows.map((r) => r.trustScore).filter((x): x is number => typeof x === "number");
          const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
          return {
            id: o.id, title: o.title, status: o.status, deadline: o.deadline_at ?? null, profileMode: o.profile_mode ?? "standard",
            applicants: rows.length, accepted: rows.filter((r) => r.status === "accepted").length,
            avgScore: avg(scores), topScore: scores.length ? Math.max(...scores) : null, avgTrust: avg(trusts), weights: rules.weights,
          };
        }));
      })();
      return offersP;
    },
    async getOfferHealthTool(offerId) {
      const { data: offer } = await db.from("pfe_offers").select("*").eq("id", offerId).eq("company_id", companyId).maybeSingle();
      if (!offer) throw new Error("Offre introuvable.");
      const [rows, rules, market] = await Promise.all([loadRankedCandidates(db, offerId), loadOfferRules(db, offerId), loadMarketOffers(db, { openOnly: true, excludeOfferId: offerId })]);
      const ins = companyInsights(rows.filter((r) => r.score).map((r) => ({
        breakdown: r.breakdown, s: { projects: r.score!.s_projects, certifications: r.score!.s_certifications, experiences: r.score!.s_experiences },
      })), rules);
      const radar = marketTrends(market);
      const vs = offerVsTrends({ id: offerId, title: offer.title, domain: offer.domain_category_id ?? null, profile_mode: offer.profile_mode ?? "standard", publishedAt: offer.published_at ?? null, rules }, radar);
      return {
        offerId, title: offer.title, insights: ins.insights.map((i) => i.text), alignment: vs.alignment, sample: ins.sample,
        missingRising: vs.missingRising.slice(0, 4).map((t) => ({ label: t.label, status: t.status, explanation: explainTrend(t, radar), explanationEn: `${TREND_STATUS_EN[t.status]} · ${explainTrend(t, radar, "en")}` })),
        declining: vs.declining.map((t) => t.label),
      };
    },
  };
}

export const offerTimeLabel = (deadline: string | null, lang: "fr" | "en") => {
  const t = timeLeft(deadline);
  if (!t) return lang === "en" ? "no deadline" : "sans date limite";
  if (t.expired) return lang === "en" ? "applications closed" : "candidatures closes";
  return lang === "en" ? t.label.replace("Il reste", "").replace("jours", "days").replace("jour", "day").replace(" et ", " and ").trim() + " left" : t.label;
};
