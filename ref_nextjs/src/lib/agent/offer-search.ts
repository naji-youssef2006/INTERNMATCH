/**
 * Recherche, analyse d'écart et comparaison sur les OFFRES RÉELLES publiées (chargées sous la session RLS de
 * l'étudiant : uniquement des données publiques d'offres). Déterministe : rien n'est inventé ; si aucune offre
 * ne correspond exactement, on le dit et on propose les plus proches réellement disponibles.
 */
import { normalizeKey } from "../import/normalize";
import { CATEGORY_LABELS } from "../certifications/labels";
import { findCity, findSkills, type SkillEntry } from "../prefill/match";
import type { RecommendedOffer } from "../recommendations";
import type { AgentAnswer, AgentSection } from "./orchestrator";
import type { Lang } from "./lang";
import { withRealCompany } from "../offers/company-name";

export type OfferQuery = {
  cities: string[]; domain: string | null; tools: string[]; maxMonths: number | null; company: string | null;
  compare: boolean; gap: boolean;
};
export type OfferGap = { missingRequired: string[]; missingOptional: string[]; matched: string[] };
export type FoundOffer = { id: string; title: string; company: string | null; city: string | null; months: number | null; domain: string | null; score: number; gap: OfferGap };
/** Plan de progression calculé sur les offres retenues (fréquences réelles, aucune invention). */
export type ActionPlan = { learnFirst: { label: string; offers: number }[]; bonus: { label: string; offers: number }[]; strengths: string[] };
export type OfferSearchResult = { query: OfferQuery; exact: boolean; relaxed: string[]; offers: FoundOffer[]; total: number; plan: ActionPlan };

const DOMAIN_WORDS: [string, RegExp][] = [
  ["ai_ml", /\b(ia|ai|intelligence artificielle|machine learning|ml|genai|llm|computer vision|vision|nlp|deep learning)\b/],
  ["data", /\b(data|donnees|bi|big data|etl|analytics?)\b/],
  ["cybersecurity", /\b(cyber\w*|securite|soc|grc|pci|pentest)\b/],
  ["devops_platform", /\b(devops|devsecops|sre|ci\/cd|kubernetes)\b/],
  ["cloud", /\b(cloud|aws|azure|gcp)\b/],
  ["networks_telecom", /\b(telecoms?|reseaux?|5g|sd-?wan|network)\b/],
  ["business_systems", /\b(erp|sap|odoo|crm|salesforce|dynamics)\b/],
  ["software_development", /\b(web|mobile|full ?stack|front|back|developpe\w*|developer|logiciel|qa|test\w*|iot|embarque|embedded)\b/],
];
const OFFER_WORDS = /\b(offres?|stages?|postes?|pfe|opportunit\w*|internships?|jobs?|positions?|annonces?)\b/;
const COMPARE = /\b(compar\w*|vs|versus|difference|entre .+ et )\b/;
const GAP = /(manque|manquant|gap|ecart|me faut|il me faut|missing|what do i need|ce qu.il me faut|pour postuler|correspond|match|suis.je pret|am i ready)/;
const SEARCH = /\b(cherche|trouve|liste|montre|affiche|quelles?|lesquelles|recommand\w*|propose|find|show|list|which|recommend|filtr\w*|y a.t.il|disponibles?)\b/;

/** La question porte-t-elle sur les offres réelles (recherche, comparaison, écart) ? */
export const isOfferQuestion = (message: string) => {
  const n = normalizeKey(message);
  return OFFER_WORDS.test(n) && (SEARCH.test(n) || COMPARE.test(n) || GAP.test(n));
};

export function parseOfferQuery(message: string, ref: { cities: string[]; skills: SkillEntry[]; companies: string[] }): OfferQuery {
  const n = normalizeKey(message);
  const cities = ref.cities.filter((c) => c !== "Autre" && new RegExp(`(?:^|[^a-z])${normalizeKey(c).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z])`).test(n));
  const months = /(\d{1,2})\s*mois/.exec(n);
  const company = ref.companies.find((c) => c.length >= 3 && n.includes(normalizeKey(c))) ?? null;
  return {
    cities: cities.length ? cities : (findCity(message, ref.cities) ? [findCity(message, ref.cities)!] : []),
    domain: DOMAIN_WORDS.find(([, re]) => re.test(n))?.[0] ?? null,
    tools: findSkills(message, ref.skills),
    maxMonths: months ? Number(months[1]) : null,
    company,
    compare: COMPARE.test(n) || cities.length > 1,
    gap: GAP.test(n),
  };
}

/** Écart exact d'après le détail du score de l'offre (mêmes règles que le classement RH). */
export function offerGap(o: RecommendedOffer): OfferGap {
  const label = (k: string) => o.rules.labels?.[k] ?? k;
  const tools = o.result.breakdown.filter((b) => b.criterion === "required_tool" || b.criterion === "desired_tool");
  return {
    missingRequired: tools.filter((b) => b.criterion === "required_tool" && b.points_obtained < b.points_possible).map((b) => label(b.key)),
    missingOptional: tools.filter((b) => b.criterion === "desired_tool" && b.points_obtained < b.points_possible).map((b) => label(b.key)),
    matched: tools.filter((b) => b.points_obtained > 0).map((b) => label(b.key)),
  };
}

const offerTools = (o: RecommendedOffer) => [...o.rules.projects.requiredTools, ...o.rules.projects.desiredTools].map((t) => t.skill_id);

/** Filtrage strict, puis assouplissement explicite (outils, durée, domaine, ville) si rien ne correspond. */
export function searchOffers(input: RecommendedOffer[], q: OfferQuery, limit = 6): OfferSearchResult {
  // Uniquement les offres rattachées à une vraie entreprise (pas « PFE », « P13 », champ vide...).
  const all = withRealCompany(input);
  const tests: [string, (o: RecommendedOffer) => boolean][] = [
    ["company", (o) => !q.company || normalizeKey(o.company ?? "").includes(normalizeKey(q.company))],
    ["tools", (o) => !q.tools.length || q.tools.every((t) => offerTools(o).includes(t))],
    ["duration", (o) => q.maxMonths === null || (o.duration ?? 99) <= q.maxMonths],
    ["domain", (o) => !q.domain || o.domain === q.domain],
    ["cities", (o) => !q.cities.length || q.cities.includes(o.city ?? "")],
  ];
  const relaxed: string[] = [];
  let pool = all.filter((o) => tests.every(([, t]) => t(o)));
  for (const [name] of tests) {
    if (pool.length) break;
    relaxed.push(name);
    pool = all.filter((o) => tests.filter(([k]) => !relaxed.includes(k)).every(([, t]) => t(o)));
  }
  const count = (key: (g: OfferGap) => string[]) => {
    const m = new Map<string, number>();
    for (const o of pool) for (const l of new Set(key(offerGap(o)))) m.set(l, (m.get(l) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([label, offers]) => ({ label, offers }));
  };
  const plan: ActionPlan = { learnFirst: count((g) => g.missingRequired).slice(0, 4), bonus: count((g) => g.missingOptional).slice(0, 3), strengths: count((g) => g.matched).slice(0, 4).map((x) => x.label) };
  const offers = [...pool].sort((a, b) => b.result.total - a.result.total || a.title.localeCompare(b.title)).slice(0, limit).map((o) => ({
    id: o.id, title: o.title, company: o.company, city: o.city, months: o.duration, domain: o.domain, score: Math.round(o.result.total), gap: offerGap(o),
  }));
  return { query: q, exact: relaxed.length === 0, relaxed, offers, total: pool.length, plan };
}

const RELAX: Record<string, { fr: string; en: string }> = {
  company: { fr: "l'entreprise", en: "the company" }, tools: { fr: "tous les outils demandés", en: "all requested tools" },
  duration: { fr: "la durée", en: "the duration" }, domain: { fr: "le domaine", en: "the domain" }, cities: { fr: "la ville", en: "the city" },
};

/** Réponse : uniquement des offres réelles, avec raisons, écarts et comparaison si demandée. */
export function offerSearchAnswer(r: OfferSearchResult, lang: Lang): AgentAnswer {
  const en = lang === "en";
  const q = r.query;
  const crit = [q.domain ? CATEGORY_LABELS[q.domain] ?? q.domain : null, ...q.cities, q.maxMonths ? `≤ ${q.maxMonths} ${en ? "months" : "mois"}` : null, q.company].filter(Boolean).join(" · ");
  if (!r.offers.length) {
    return { title: en ? "No matching offer" : "Aucune offre correspondante", summary: en ? "No published offer is available right now." : "Aucune offre publiée n'est disponible pour le moment.", sections: [], actions: [{ label: en ? "Offers & market" : "Offres & Marché", href: "/student/offers" }] };
  }
  const line = (o: FoundOffer) => `${o.title}${o.company ? ` · ${o.company}` : ""} · ${o.city ?? "?"} · ${o.months ? `${o.months} ${en ? "months" : "mois"}` : "?"} · ${o.score}/100`;
  const why = (o: FoundOffer) => (o.gap.matched.length ? `${en ? "Why it fits" : "Pourquoi"} : ${o.gap.matched.slice(0, 4).join(", ")}` : null);
  const gapTxt = (o: FoundOffer) => [
    o.gap.missingRequired.length ? `${en ? "Missing required" : "Indispensables manquants"} : ${o.gap.missingRequired.join(", ")}` : (en ? "All required tools covered" : "Tous les indispensables couverts"),
    o.gap.missingOptional.length ? `${en ? "Would strengthen" : "Renforcerait ta candidature"} : ${o.gap.missingOptional.join(", ")}` : null,
  ].filter(Boolean).join(" · ");
  // Écarts détaillés seulement si demandés (« qu'est-ce qui me manque ») ; sinon la liste et la raison du match.
  const sections: AgentSection[] = r.offers.slice(0, q.gap ? 3 : 6).map((o) => ({ heading: line(o), bullets: [why(o), q.gap ? gapTxt(o) : null].filter((x): x is string => Boolean(x)) }));
  if (q.compare) {
    const groups = new Map<string, FoundOffer[]>();
    const key = (o: FoundOffer) => (q.cities.length > 1 ? o.city ?? "?" : o.domain ? CATEGORY_LABELS[o.domain] ?? o.domain : "?");
    for (const o of r.offers) groups.set(key(o), [...(groups.get(key(o)) ?? []), o]);
    sections.unshift({
      heading: en ? "Comparison" : "Comparaison",
      bullets: [...groups].map(([g, os]) => `${g} : ${os.length} ${en ? "offer(s)" : "offre(s)"}, ${en ? "best fit" : "meilleure"} ${Math.max(...os.map((o) => o.score))}/100 (${os.sort((a, b) => b.score - a.score)[0].title})`),
    });
  }
  if (q.gap) sections.push(planSection(r, lang));
  const relaxedTxt = r.relaxed.map((k) => RELAX[k][lang]).join(", ");
  return {
    title: en ? "Real offers for you" : "Offres réelles pour toi",
    summary: r.exact
      ? (en ? `${r.total} published offer(s) match${crit ? ` (${crit})` : ""}. Best fit: ${r.offers[0].title} (${r.offers[0].score}/100).` : `${r.total} offre(s) publiée(s) correspondent${crit ? ` (${crit})` : ""}. Meilleure : ${r.offers[0].title} (${r.offers[0].score}/100).`)
      : (en ? `No offer matches exactly${crit ? ` (${crit})` : ""}. Closest real offers, ignoring ${relaxedTxt}:` : `Aucune offre ne correspond exactement${crit ? ` (${crit})` : ""}. Voici les offres réelles les plus proches, sans tenir compte de ${relaxedTxt} :`),
    sections,
    actions: r.offers.slice(0, 2).map((o) => ({ label: `${en ? "See" : "Voir"} : ${o.title}`.slice(0, 60), href: `/student/offers/${o.id}` })),
  };
}

/** Plan d'action : quoi apprendre d'abord, mini-projet à montrer, angle CV / pitch (tout issu des offres retenues). */
export function planSection(r: OfferSearchResult, lang: Lang): AgentSection {
  const en = lang === "en";
  const p = r.plan;
  const top = r.offers[0];
  const bullets: string[] = [];
  if (p.learnFirst.length) {
    bullets.push(`${en ? "Learn first" : "À apprendre en priorité"} : ${p.learnFirst.map((x) => `${x.label} (${en ? "required in" : "indispensable dans"} ${x.offers}/${r.total})`).join(", ")}`);
    const stack = p.learnFirst.slice(0, 3).map((x) => x.label).join(" + ");
    const domain = top?.domain ? CATEGORY_LABELS[top.domain] ?? top.domain : null;
    bullets.push(en
      ? `Mini-project to show: a small ${domain ?? "PFE"} project using ${stack}, on a public GitHub repo with a README and a demo (proof level 1).`
      : `Mini-projet à montrer : un petit projet ${domain ?? "PFE"} avec ${stack}, sur un dépôt GitHub public avec README et démo (preuve niveau 1).`);
  } else {
    bullets.push(en ? "You already cover every required tool of these offers: prove them with linked projects." : "Tu couvres déjà tous les outils indispensables de ces offres : prouve-les avec des projets liés.");
  }
  if (p.bonus.length) bullets.push(`${en ? "To stand out" : "Pour te démarquer"} : ${p.bonus.map((x) => x.label).join(", ")}`);
  if (top) {
    bullets.push(p.strengths.length
      ? (en ? `CV / pitch for “${top.title}”${top.company ? ` (${top.company})` : ""}: lead with ${p.strengths.slice(0, 3).join(", ")} and one measurable project result.` : `CV / pitch pour « ${top.title} »${top.company ? ` (${top.company})` : ""} : mets en avant ${p.strengths.slice(0, 3).join(", ")} et un résultat chiffré de projet.`)
      : (en ? `CV / pitch for “${top.title}”: show a first project with its required tools before applying.` : `CV / pitch pour « ${top.title} » : montre d'abord un projet avec ses outils indispensables avant de postuler.`));
  }
  return { heading: en ? "Action plan" : "Plan d'action", bullets };
}

/* ------------------------------ Marché : fréquences et tendances réelles ------------------------------ */

export type ToolStat = { skill_id: string; label: string; required: number; desired: number; share: number };
export type MarketStats = {
  scope: { domains: string[]; cities: string[] }; total: number;
  tools: ToolStat[]; cities: [string, number][]; domains: [string, number][]; companies: [string, number][];
  focus: (ToolStat & { trend: { recent: number; previous: number; recentN: number; previousN: number } | null })[];
};

const STATS_Q = /(tendance|de plus en plus|demande|reviennent|frequen|populaire|le plus (recherche|demande|cite)|les plus (demande|recherche)|top \d*|statisti|repartition|combien d.offres|quelles? (competences|technos|technologies|outils)|most (in )?demand|in demand|trend|how many offers|most (common|requested)|which (skills|tools))/;
/** Question de marché (fréquences, tendances, répartition), distincte d'une demande de matching personnel. */
export const isMarketQuestion = (message: string) => STATS_Q.test(normalizeKey(message)) && !GAP.test(normalizeKey(message));
const countBy = (xs: (string | null)[]) => [...xs.reduce((m, x) => (x ? m.set(x, (m.get(x) ?? 0) + 1) : m), new Map<string, number>())].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

/** Statistiques sur les offres publiées (périmètre : domaines / villes cités ; outils cités = focus). */
export function marketStats(input: RecommendedOffer[], message: string, ref: { cities: string[]; skills: SkillEntry[] }): MarketStats {
  const all = withRealCompany(input);
  const q = parseOfferQuery(message, { ...ref, companies: [] });
  // Un outil cité (« Kubernetes ») est le sujet de la question, pas un périmètre de domaine.
  let n = normalizeKey(message);
  for (const id of q.tools) {
    const s = ref.skills.find((k) => k.skill_id === id);
    for (const name of s ? [s.label, ...s.aliases] : []) n = n.split(normalizeKey(name)).join(" ");
  }
  const domains = DOMAIN_WORDS.filter(([, re]) => re.test(n)).map(([d]) => d).filter((d) => d !== "software_development" || /\b(web|mobile|full ?stack|front|back|developpe\w*|developer|logiciel|qa|iot)\b/.test(n));
  const focusIds = q.tools;
  const scope = all.filter((o) => (!domains.length || domains.includes(o.domain ?? "")) && (!q.cities.length || q.cities.includes(o.city ?? "")));
  const pool = scope.length ? scope : all;
  const stat = new Map<string, ToolStat>();
  for (const o of pool) {
    const add = (id: string, kind: "required" | "desired") => {
      const s = stat.get(id) ?? { skill_id: id, label: o.rules.labels?.[id] ?? id, required: 0, desired: 0, share: 0 };
      s[kind]++;
      stat.set(id, s);
    };
    o.rules.projects.requiredTools.forEach((t) => add(t.skill_id, "required"));
    o.rules.projects.desiredTools.forEach((t) => add(t.skill_id, "desired"));
  }
  for (const s of stat.values()) s.share = (s.required + s.desired) / Math.max(1, pool.length);
  const tools = [...stat.values()].sort((a, b) => b.required + b.desired - (a.required + a.desired) || b.required - a.required || a.label.localeCompare(b.label));
  // Tendance : offres les plus récentes (moitié) vs les plus anciennes, si au moins 6 offres datées.
  const dated = [...all].filter((o) => o.published_at).sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""));
  const half = Math.floor(dated.length / 2);
  const has = (o: RecommendedOffer, id: string) => [...o.rules.projects.requiredTools, ...o.rules.projects.desiredTools].some((t) => t.skill_id === id);
  const focus = focusIds.map((id) => {
    const s = stat.get(id) ?? { skill_id: id, label: ref.skills.find((k) => k.skill_id === id)?.label ?? id, required: 0, desired: 0, share: 0 };
    const recent = dated.slice(0, half), previous = dated.slice(half);
    return { ...s, trend: dated.length >= 6 ? { recent: recent.filter((o) => has(o, id)).length, previous: previous.filter((o) => has(o, id)).length, recentN: recent.length, previousN: previous.length } : null };
  });
  return {
    scope: { domains: scope.length ? domains : [], cities: scope.length ? q.cities : [] }, total: pool.length, tools,
    cities: countBy(pool.map((o) => o.city)), domains: countBy(pool.map((o) => o.domain)), companies: countBy(pool.map((o) => o.company)), focus,
  };
}

const pct = (x: number) => `${Math.round(x * 100)} %`;
/** Réponse chiffrée et nuancée ; indispensable et souhaitable toujours distingués. */
export function marketStatsAnswer(s: MarketStats, lang: Lang): AgentAnswer {
  const en = lang === "en";
  const scope = [...s.scope.domains.map((d) => CATEGORY_LABELS[d] ?? d), ...s.scope.cities].join(" · ");
  const of = `${s.total} ${en ? "published offer(s)" : "offre(s) publiée(s)"}${scope ? ` (${scope})` : ""}`;
  const toolLine = (t: ToolStat) => `${t.label} : ${t.required + t.desired}/${s.total} (${pct(t.share)}) · ${en ? "required" : "indispensable"} ${t.required}, ${en ? "nice-to-have" : "souhaitable"} ${t.desired}`;
  const sections: AgentSection[] = [];
  let summary: string;
  if (s.focus.length) {
    sections.push({
      heading: en ? "In the database" : "Dans la base",
      bullets: s.focus.map((f) => {
        const base = f.required + f.desired ? toolLine(f) : `${f.label} : ${en ? "asked in no offer of this scope" : "demandé dans aucune offre de ce périmètre"}`;
        if (!f.trend) return `${base}. ${en ? "Not enough dated offers to measure a trend." : "Pas assez d'offres datées pour mesurer une tendance."}`;
        const r = f.trend.recent / Math.max(1, f.trend.recentN), p = f.trend.previous / Math.max(1, f.trend.previousN);
        const dir = r > p + 0.05 ? (en ? "more frequent" : "plus fréquent") : r < p - 0.05 ? (en ? "less frequent" : "moins fréquent") : (en ? "stable" : "stable");
        return `${base}. ${en ? "Recent half" : "Moitié récente"} ${f.trend.recent}/${f.trend.recentN} vs ${f.trend.previous}/${f.trend.previousN} ${en ? "before" : "avant"} : ${dir}${en ? " (all offers, small sample: indicative)" : " (toutes offres, petit échantillon : indicatif)"}.`;
      }),
    });
    const f = s.focus[0];
    summary = en ? `${f.label} appears in ${f.required + f.desired} of ${of}, ${f.required} as required.` : `${f.label} apparaît dans ${f.required + f.desired} des ${of}, dont ${f.required} en indispensable.`;
  } else {
    summary = en ? `Most requested tools across ${of}.` : `Outils les plus demandés sur les ${of}.`;
  }
  sections.push({ heading: en ? "Top tools" : "Outils les plus demandés", bullets: s.tools.slice(0, 6).map(toolLine) });
  sections.push({
    heading: en ? "Breakdown" : "Répartition",
    bullets: [
      `${en ? "Cities" : "Villes"} : ${s.cities.slice(0, 5).map(([c, n]) => `${c} ${n}`).join(", ")}`,
      `${en ? "Domains" : "Domaines"} : ${s.domains.slice(0, 5).map(([d, n]) => `${CATEGORY_LABELS[d] ?? d} ${n}`).join(", ")}`,
      `${en ? "Companies" : "Entreprises"} : ${s.companies.slice(0, 5).map(([c, n]) => `${c} ${n}`).join(", ")}`,
    ],
  });
  sections.push({ heading: en ? "Next step" : "Prochaine étape", bullets: [en ? "Ask me “which of these offers fit me?” to see your gaps offer by offer." : "Demande-moi « lesquelles de ces offres me correspondent ? » pour voir tes écarts offre par offre."] });
  return { title: en ? "Market from real offers" : "Marché d'après les offres réelles", summary, sections, actions: [{ label: en ? "Offers & market" : "Offres & Marché", href: "/student/offers" }] };
}