/**
 * RAG, étape RETRIEVE : contexte factuel compact pour le LLM, construit en lecture seule sous la session RLS
 * de l'utilisateur. Tous les chiffres viennent du moteur déterministe (scoreCandidate, radar, simulation).
 * Aucune donnée d'un autre utilisateur : pas de nom, d'email ni d'identifiant de candidat, seulement des agrégats.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeKey } from "../import/normalize";
import { withRealCompany } from "../offers/company-name";
import { marketTrends, TREND_STATUS_EN, type MarketOffer } from "../market";
import { simulateMarket, tierLabel } from "../market-sim";
import { catalogByIds } from "../market-sim-load";
import { loadMarketOffers, loadOfferContexts, type OfferContexts } from "../recommendations";
import { detectRole, roleLabel } from "../roles";
import type { RoleId } from "../roles-catalog";
import { loadOfferRules } from "../scoring/load";
import { encodeHypothesis, type CatalogCert, type Hypothesis } from "../whatif";
import { createCompanyTools, type CompanyTools } from "./company";
import { pageGuide } from "./guides";
import { knowledgeText, matchKnowledge, type Audience } from "./knowledge";
import type { Lang } from "./lang";
import type { AgentAction } from "./orchestrator";
import { createAgentTools, type AgentTools } from "./tools";

export type RagSource = "profile" | "market" | "trends" | "role" | "whatif" | "company" | "knowledge" | "guide";
export type RagTrace = { source: RagSource; ms: number; ok: boolean };

export type RagStudent = {
  profile: {
    skills: { label: string; proofTier: 1 | 2 | 3 | 4 }[];
    projects: { name: string; proofTier: 1 | 2 | 3 | 4; skills: number }[];
    certifications: { name: string; status: "validated" | "pending" }[];
    experiences: number; experienceMonths: number;
    applications: { offer: string; status: string }[];
  } | null;
  market: { openOffers: number; topOffers: { id: string; title: string; company: string | null; score: number; applied: boolean; missing: { label: string; pts: number }[] }[] } | null;
  trends: { rising: { label: string; status: string; youHaveIt: boolean }[]; declining: string[] } | null;
  role: {
    id: RoleId; label: string; matchMode: string; offersAnalysed: number;
    keySkills: { label: string; sharePct: number; youHaveIt: boolean }[];
    certifications: { name: string; avgGain: number; maxGain: number; offersImproved: number }[];
    projects: { title: string; avgGain: number; skills: string[]; deliverables: string[] }[];
    roadmap: string[];
  } | null;
  scenario: {
    /** Simulation limitée aux postes auxquels l'étudiant a postulé (aucune moyenne sur le marché). */
    added: string[]; assumption: string; appliedOffers: number; offersImproved: number; tierUps: number;
    perOffer: { title: string; company: string | null; before: number; after: number; delta: number; tier: string; reasons: string[] }[];
  } | null;
};
export type RagCompany = {
  offers: {
    title: string; status: string; applicants: number; accepted: number; avgScore: number | null; topScore: number | null;
    avgProofPct: number | null; weights: { projects: number; certifications: number; experiences: number }; profileMode: string;
    requiredSkills: string[]; scoreDistribution: { under40: number; from40to69: number; atLeast70: number } | null;
  }[];
  marketTrends: { label: string; status: string }[];
};
export type RagContext = {
  audience: Audience; lang: Lang; pathname: string | null; targetRole: RoleId | null;
  sources: RagSource[]; trace: RagTrace[];
  student?: RagStudent; company?: RagCompany;
  knowledge: { title: string; bullets: string[] }[];
  guide: { title: string; steps: string[] } | null;
  /** Seuls liens que le LLM peut proposer (validés ensuite côté serveur). */
  links: AgentAction[];
};

export type CompanyOfferDetail = { offerId: string; requiredSkills: string[]; scores: number[] };
export type RagDeps = {
  studentTools?: AgentTools;
  offerContexts?: () => Promise<OfferContexts>;
  catalog?: (ids: string[]) => Promise<CatalogCert[]>;
  companyTools?: CompanyTools | null;
  companyDetails?: (offerIds: string[]) => Promise<CompanyOfferDetail[]>;
  marketOffers?: () => Promise<MarketOffer[]>;
};
export type RagInput = {
  db?: SupabaseClient; admin?: SupabaseClient;
  profile: { id: string; role: string; companyId?: string | null } | null;
  audience: Audience; message: string; history?: { role: "user" | "assistant"; content: string }[];
  pathname?: string | null; targetRole?: RoleId | null; lang: Lang;
  deps?: RagDeps;
};

const r1 = (n: number) => Math.round(n * 10) / 10;
const memo = <T>(f: () => Promise<T>) => { let p: Promise<T> | null = null; return () => (p ??= f()); };

/** Dépendances réelles : clients Supabase de l'utilisateur (RLS). Le client admin ne sert qu'aux agrégats anonymes. */
export function ragDepsFromDb(input: { db: SupabaseClient; admin?: SupabaseClient; audience: Audience; studentId?: string; companyId?: string | null; role?: RoleId | null }): RagDeps {
  const { db, admin, audience } = input;
  if (audience === "student" && input.studentId) {
    const studentId = input.studentId;
    return {
      studentTools: createAgentTools({ db, admin: admin ?? db, studentId, role: input.role ?? null }),
      offerContexts: memo(() => loadOfferContexts(db, studentId, { openOnly: true })),
      catalog: (ids) => catalogByIds(db, ids),
    };
  }
  if (audience === "company" && input.companyId) {
    const companyId = input.companyId;
    return {
      companyTools: createCompanyTools({ db, companyId }),
      marketOffers: memo(() => loadMarketOffers(db, { openOnly: true })),
      companyDetails: async (offerIds) => {
        if (!offerIds.length) return [];
        // RLS : un recruteur ne lit que les scores des candidatures reçues sur les offres de son entreprise.
        const [rules, { data: scores }] = await Promise.all([
          Promise.all(offerIds.map((id) => loadOfferRules(db, id).catch(() => null))),
          db.from("score_results").select("offer_id, total").in("offer_id", offerIds),
        ]);
        return offerIds.map((offerId, i) => ({
          offerId,
          requiredSkills: (rules[i]?.projects.requiredTools ?? []).map((t) => rules[i]!.labels?.[t.skill_id] ?? t.skill_id).slice(0, 8),
          scores: (scores ?? []).filter((s) => s.offer_id === offerId).map((s) => Number(s.total)).filter(Number.isFinite),
        }));
      },
    };
  }
  return {};
}

/* ------------------------------ Scénario « Et si... ? » ------------------------------ */
const WHATIF = /(et si|what if|si j.?ajout|j.?ajoute|if i add|i add|simul|combien (de points )?(je )?(gagn|gagnerai)|how (many|much) points|ajouter|rajout|adding)/;
const ALSO = /(?<![a-z])(aussi|egalement|en plus|also|too|as well)(?![a-z])/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const contains = (text: string, term: string) => term.length >= 2 && new RegExp(`(?<![a-z0-9])${esc(term)}(?![a-z0-9])`).test(text);

/** Compétences citées dans un message, reconnues parmi les outils demandés par les offres (libellé ou identifiant). */
export function skillsInMessage(message: string, vocabulary: Map<string, string>): string[] {
  const n = normalizeKey(message);
  const out: string[] = [];
  for (const [id, label] of vocabulary) {
    const terms = [normalizeKey(label), normalizeKey(id.replace(/^custom:/, "").replace(/[_-]+/g, " "))];
    if (terms.some((t) => contains(n, t))) out.push(id);
  }
  return out;
}
/** Niveau de preuve implicite d'un scénario, d'après la formulation (défaut : projet GitHub public prouvé). */
export function scenarioProofTier(message: string): 1 | 2 | 3 | 4 {
  const n = normalizeKey(message);
  if (/(declar|sans preuve|without proof|no proof)/.test(n)) return 4;
  if (/(video|architecture)/.test(n)) return 2;
  if (/(sans github|lien seul|link only|without github)/.test(n)) return 3;
  return 1;
}
/** Hypothèse extraite du message (et du scénario précédent si « aussi »), ou null si pas de scénario. */
export function parseScenario(message: string, history: { role: string; content: string }[], vocabulary: Map<string, string>): Hypothesis | null {
  const n = normalizeKey(message);
  if (!WHATIF.test(n)) return null;
  let skills = skillsInMessage(message, vocabulary);
  if (ALSO.test(n)) {
    const prev = [...history].reverse().find((m) => m.role === "user" && WHATIF.test(normalizeKey(m.content)));
    if (prev) skills = [...new Set([...skillsInMessage(prev.content, vocabulary), ...skills])];
  }
  if (!skills.length) return null;
  const tier = scenarioProofTier(message);
  return { certIds: [], projects: [{ name: "Projet simulé", skills: skills.slice(0, 20), tasks: [], github: tier === 1, proofTier: tier }] };
}
const TIER_TEXT: Record<1 | 2 | 3 | 4, { fr: string; en: string }> = {
  1: { fr: "nouveau projet avec dépôt GitHub public (preuve niveau 1, 100 %)", en: "new project with a public GitHub repo (proof level 1, 100%)" },
  2: { fr: "nouveau projet avec vidéo et architecture (preuve niveau 2, 75 %)", en: "new project with video and architecture (proof level 2, 75%)" },
  3: { fr: "nouveau projet avec lien sans preuve complète (niveau 3, 45 %)", en: "new project with a link but incomplete proof (level 3, 45%)" },
  4: { fr: "nouveau projet déclaratif (niveau 4, 20 %)", en: "new self-declared project (level 4, 20%)" },
};

async function timed<T>(trace: RagTrace[], source: RagSource, f: () => Promise<T>): Promise<T | null> {
  const t = performance.now();
  try {
    const r = await f();
    trace.push({ source, ms: Math.round(performance.now() - t), ok: true });
    return r;
  } catch {
    trace.push({ source, ms: Math.round(performance.now() - t), ok: false });
    return null;
  }
}

/** Construit le contexte RAG de l'utilisateur connecté (ou du visiteur). Lecture seule. */
export async function retrieveRagContext(input: RagInput): Promise<RagContext> {
  const { audience, message, lang } = input;
  const history = input.history ?? [];
  const pathname = input.pathname ?? null;
  const trace: RagTrace[] = [];
  const en = lang === "en";
  const targetRole = audience === "student" ? (detectRole(message) ?? input.targetRole ?? null) : null;
  const deps = input.deps ?? (input.db
    ? ragDepsFromDb({ db: input.db, admin: input.admin, audience, studentId: input.profile?.role === "student" ? input.profile.id : undefined, companyId: input.profile?.companyId ?? null, role: targetRole })
    : {});
  const links: AgentAction[] = [];
  const link = (label: string, href: string) => { if (!links.some((l) => l.href === href)) links.push({ label, href }); };

  const k = matchKnowledge(message, audience);
  const knowledge = k ? [{ title: knowledgeText(k, lang).title, bullets: knowledgeText(k, lang).bullets }] : [];
  if (k?.href) link(en ? "Open" : "Ouvrir", k.href);
  const guide = pageGuide(pathname, lang);

  const ctx: RagContext = { audience, lang, pathname, targetRole, sources: [], trace, knowledge, guide, links };
  if (k) trace.push({ source: "knowledge", ms: 0, ok: true });
  if (guide) trace.push({ source: "guide", ms: 0, ok: true });

  if (audience === "student" && deps.studentTools) {
    const t = deps.studentTools;
    const [p, top, tr, role] = await Promise.all([
      timed(trace, "profile", () => t.getStudentProfileSummary()),
      timed(trace, "market", () => t.getTopMatchingOffersTool(5)),
      timed(trace, "trends", () => t.getMarketTrendsTool()),
      targetRole && t.getRoleRecommendationsTool ? timed(trace, "role", () => t.getRoleRecommendationsTool!(lang)) : Promise.resolve(null),
    ]);
    const student: RagStudent = {
      profile: p ? {
        skills: p.skills.slice(0, 30).map((s) => ({ label: s.label, proofTier: s.proofTier })),
        projects: p.projects.slice(0, 10),
        certifications: p.certifications.slice(0, 10).map((c) => ({ name: c.name, status: c.validated ? "validated" : "pending" })),
        experiences: p.experiences, experienceMonths: p.experienceMonths,
        applications: p.applications.slice(0, 10).map((a) => ({ offer: a.title, status: a.status })),
      } : null,
      market: top ? {
        openOffers: tr?.radar.totalOffers ?? top.length,
        topOffers: withRealCompany(top).slice(0, 5).map((o) => ({
          id: o.id, title: o.title, company: o.company, score: r1(o.total), applied: Boolean(o.applicationId),
          missing: o.lost.slice(0, 4).map((l) => ({ label: l.label, pts: r1(l.pts) })),
        })),
      } : null,
      trends: tr ? {
        rising: tr.rising.slice(0, 6).map((x) => ({ label: x.label, status: en ? TREND_STATUS_EN[x.status] : x.status, youHaveIt: x.coverage.has })),
        declining: tr.declining.slice(0, 3).map((x) => x.label),
      } : null,
      role: role ? {
        id: role.role, label: roleLabel(role.role, lang), matchMode: role.mode, offersAnalysed: role.totalOffers,
        keySkills: role.keySkills.slice(0, 8).map((s) => ({ label: s.label, sharePct: Math.round(s.share * 100), youHaveIt: s.coverage.has })),
        certifications: role.certifications.slice(0, 4).map((c) => ({ name: c.cert.name, avgGain: r1(c.avgGain), maxGain: r1(c.maxGain), offersImproved: c.offersImproved })),
        projects: role.projects.slice(0, 3).map((x) => ({ title: x.title, avgGain: r1(x.avgGain), skills: x.skills.map((s) => s.label), deliverables: x.deliverables.slice(0, 4) })),
        roadmap: role.roadmap.map((r) => r[lang]).slice(0, 6),
      } : null,
      scenario: null,
    };

    // Scénario « Et si... ? » : simulation déterministe sur les seuls postes auxquels l'étudiant a postulé.
    const applied = new Set((p?.applications ?? []).map((a) => a.offerId));
    if (deps.offerContexts && applied.size && WHATIF.test(normalizeKey(message))) {
      const contexts = await timed(trace, "whatif", deps.offerContexts);
      if (contexts) {
        const vocabulary = new Map<string, string>();
        for (const o of contexts.offers) {
          const r = o.rules;
          for (const x of [...r.projects.requiredTools, ...r.projects.desiredTools]) vocabulary.set(x.skill_id, r.labels?.[x.skill_id] ?? x.skill_id);
          for (const id of r.projects.relatedTools ?? []) if (!vocabulary.has(id) && r.labels?.[id]) vocabulary.set(id, r.labels[id]);
        }
        const h = parseScenario(message, history, vocabulary);
        if (h) {
          const catalog = deps.catalog ? await deps.catalog(h.certIds) : [];
          const mine = contexts.offers.filter((o) => applied.has(o.id));
          const sim = simulateMarket(mine.map((o) => ({ id: o.id, title: o.title, company: o.company, rules: o.rules })), contexts.candidate, contexts.cfg, h, catalog);
          const tier = h.projects[0]?.proofTier ?? 1;
          student.scenario = {
            added: h.projects.flatMap((x) => x.skills).map((id) => vocabulary.get(id) ?? id),
            assumption: TIER_TEXT[tier][lang],
            appliedOffers: sim.totalOffers, offersImproved: sim.offersImproved, tierUps: sim.tierUps,
            perOffer: sim.offers.slice(0, 5).map((o) => ({
              title: o.title, company: o.company, before: r1(o.before), after: r1(o.after), delta: r1(o.delta), tier: tierLabel(o.tierAfter, lang),
              reasons: o.criteria.slice(0, 3).map((c) => `${c.label} (+${r1(c.gain)})`),
            })),
          };
          link(en ? "Open in the simulator" : "Ouvrir dans le simulateur", `/student/simulator?sim=${encodeHypothesis(h)}`);
        }
      }
    }
    ctx.student = student;
    if (student.market?.topOffers[0]) link(en ? "See the offer" : "Voir l'offre", `/student/offers/${student.market.topOffers[0].id}`);
    if (targetRole) link(en ? "Targeted recommendations" : "Recommandations ciblées", `/student/recommendations?role=${targetRole}`);
    link(en ? "Offers & market" : "Offres & Marché", "/student/offers");
    link(en ? "What-if simulator" : "Simulateur Et si...?", "/student/simulator");
    link(en ? "Add a project" : "Ajouter un projet", "/student/profile?add=project");
  }

  if (audience === "company" && deps.companyTools) {
    const ct = deps.companyTools;
    const [offers, market] = await Promise.all([
      timed(trace, "company", () => ct.getMyOffersTool()),
      deps.marketOffers ? timed(trace, "trends", deps.marketOffers) : Promise.resolve(null),
    ]);
    const list = [...(offers ?? [])].sort((a, b) => Number(b.status === "published") - Number(a.status === "published")).slice(0, 6);
    const details = deps.companyDetails ? (await timed(trace, "company", () => deps.companyDetails!(list.slice(0, 3).map((o) => o.id)))) ?? [] : [];
    const byId = new Map(details.map((d) => [d.offerId, d]));
    const radar = market ? marketTrends(market) : null;
    ctx.company = {
      offers: list.map((o) => {
        const d = byId.get(o.id);
        return {
          title: o.title, status: o.status, applicants: o.applicants, accepted: o.accepted,
          avgScore: o.avgScore === null ? null : r1(o.avgScore), topScore: o.topScore === null ? null : r1(o.topScore),
          avgProofPct: o.avgTrust === null ? null : Math.round(o.avgTrust), weights: o.weights, profileMode: o.profileMode,
          requiredSkills: d?.requiredSkills ?? [],
          // Distribution anonyme : seulement des effectifs par tranche, jamais un score individuel identifiable.
          scoreDistribution: d && d.scores.length ? {
            under40: d.scores.filter((s) => s < 40).length,
            from40to69: d.scores.filter((s) => s >= 40 && s < 70).length,
            atLeast70: d.scores.filter((s) => s >= 70).length,
          } : null,
        };
      }),
      marketTrends: radar ? radar.items.filter((i) => i.status === "En forte hausse" || i.status === "Émergent").slice(0, 6).map((i) => ({ label: i.label, status: en ? TREND_STATUS_EN[i.status] : i.status })) : [],
    };
    const first = list[0];
    if (first) {
      link(en ? "Open the ranking" : "Ouvrir le classement", `/company/offers/${first.id}/candidates`);
      link(en ? "See insights" : "Voir les suggestions", `/company/offers/${first.id}/insights`);
    }
    link(en ? "Create an offer" : "Créer une offre", "/company/offers/new");
  }

  ctx.sources = [...new Set(trace.filter((t) => t.ok).map((t) => t.source))];
  return ctx;
}
