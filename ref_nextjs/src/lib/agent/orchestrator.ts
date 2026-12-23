/**
 * Coach PFE : orchestrateur déterministe d'intentions et d'outils, 100 % gratuit, bilingue FR / EN.
 * Chaque chiffre de la réponse provient d'un outil tracé (nom, durée, succès). Aucune écriture en base.
 */
import { normalizeKey } from "../import/normalize";
import { coverageText, explainTrend, TREND_STATUS_EN } from "../market";
import type { Hypothesis } from "../whatif";
import { TOOL_LABELS, type Intent, type ToolId } from "./quick";
import type { AgentTools, ProfileSummary, SimulationToolResult, TopOffer, TrendLever, TrendsToolResult } from "./tools";
import type { Engine } from "./rephrase";
import type { Lang } from "./lang";

export type ToolTrace = { id: ToolId; label: string; ms: number; ok: boolean; detail?: string };
export type AgentAction = { label: string; href: string };
export type AgentSection = { heading: string; bullets: string[] };
/** `body` : contenu long en Markdown (mentor, code, entretien), affiché en entier sans résumé ni troncature. */
export type AgentAnswer = { title: string; summary: string; sections: AgentSection[]; actions: AgentAction[]; body?: string };
export type AgentResult = { question: string; intents: Intent[]; answer: AgentAnswer; tools: ToolTrace[]; totalMs: number; engine: Engine };

const TOOL_ORDER: ToolId[] = ["intent", "knowledge", "profile", "role", "trends", "market", "offers", "company", "whatif", "inspector", "mentor", "interview", "groq"];
const NEEDS: Record<Intent, ToolId[]> = {
  trends: ["profile", "trends"],
  best_lever: ["profile", "trends", "offers", "whatif"],
  plan_30: ["profile", "trends", "offers", "whatif"],
  weaknesses: ["profile", "offers", "trends"],
  offers: ["profile", "offers"],
  profile: ["profile"],
};
export const MAX_SIMULATIONS = 6;

const PATTERNS: [Intent, RegExp, RegExp][] = [
  ["plan_30", /\bplan\b|30 jours|semaine|feuille de route|programme|planning/, /\bplan\b|30 days|30-day|roadmap|week by week|schedule/],
  ["best_lever", /levier|gagner des places|progresser|ameliorer mon (score|rang|classement)|meilleur moyen|par quoi commencer|priorit/, /best lever|biggest lever|improve my (score|rank|ranking|chances)|gain (places|ranks)|climb|what should i do first|quick win/],
  ["weaknesses", /faibl|lacune|ce qui me manque|points? a ameliorer|je perds|perdu/, /\bweak|\bgaps?\b|what am i missing|what do i lack|lacking/],
  ["trends", /tendan|de plus en plus|marche|demandent|monte|hausse|populaire|recherchent/, /trend|in demand|increasingly|rising|growing|hot skills|what do (companies|employers|recruiters) (want|look for|ask)/],
  ["offers", /offres? (compatible|ouverte)|compatib|ou postuler|quelle offre/, /matching offers|best offers|best matches|where (should i|to) apply|which offer|compatible offers/],
  ["profile", /mon profil|mes competences|resume mon|qui suis/, /my profile|my skills|summari[sz]e me|about me/],
];

/** Intentions explicitement exprimées (FR ou EN, sans accents ni casse) ; vide si aucune. */
export function explicitIntents(question: string): Intent[] {
  const q = normalizeKey(question);
  return PATTERNS.filter(([, fr, en]) => fr.test(q) || en.test(q)).map(([i]) => i);
}

/** Intentions détectées ; par défaut : meilleur levier + tendances. */
export function detectIntents(question: string): Intent[] {
  const e = explicitIntents(question);
  return e.length ? e : ["best_lever", "trends"];
}

export type Lever = { key: string; label: string; why: string; hypothesis: Hypothesis; sim: SimulationToolResult };

const EN_LABELS: Record<string, string> = {
  "Certifications de l'offre": "Offer certifications", "Durée d'expérience pertinente": "Relevant experience duration",
  "Signal lien public": "Public link signal", "Signal dépôt actif": "Active repository signal", "Signal rôle précisé": "Stated team role signal",
  "Outils pertinents en plus": "Extra relevant tools",
};
export const tr = (label: string, lang: Lang) => (lang === "en" ? EN_LABELS[label] ?? label : label);
const fmt = (n: number, lang: Lang = "fr") => (lang === "fr" ? n.toFixed(1).replace(".", ",") : n.toFixed(1));
const status = (s: string, lang: Lang) => (lang === "en" ? TREND_STATUS_EN[s as keyof typeof TREND_STATUS_EN] ?? s : s);

/** Leviers candidats : tendances montantes non acquises, puis points perdus sur les offres les plus compatibles. */
export function leverCandidates(trends: TrendsToolResult | null, offers: TopOffer[] | null, lang: Lang = "fr"): Omit<Lever, "sim">[] {
  const out: Omit<Lever, "sim">[] = [];
  const seen = new Set<string>();
  const push = (key: string, label: string, why: string, h: Hypothesis | null) => {
    if (!h) return;
    const id = JSON.stringify(h);
    if (seen.has(id) || seen.has(key)) return;
    seen.add(id);
    seen.add(key);
    out.push({ key, label, why, hypothesis: h });
  };
  const en = lang === "en";
  for (const t of [...(trends?.rising ?? []), ...(trends?.stable ?? [])]) {
    if (t.coverage.has && (t.coverage.proofTier ?? 1) <= 2) continue;
    const label = t.kind === "certification" ? (en ? `Get a certification in ${t.label}` : `Obtenir une certification en ${t.label}`)
      : t.kind === "skill" ? (en ? `Prove ${t.label}` : `Prouver ${t.label}`) : en ? `Demonstrate ${t.label}` : `Démontrer ${t.label}`;
    const why = en ? `${status(t.status, lang)} · ${explainTrend(t, trends!.radar, "en")}` : `${t.status} · ${t.explanation}`;
    push(`${t.kind}:${t.key}`, label, why, t.hypothesis);
  }
  for (const o of offers ?? []) {
    for (const l of o.lost) {
      const lost = en ? `−${fmt(l.pts, lang)} pts lost on “${o.title}”` : `−${fmt(l.pts)} pts perdus sur « ${o.title} »`;
      if (l.criterion === "required_tool" || l.criterion === "desired_tool") push(`skill:${l.key}`, en ? `Prove ${l.label}` : `Prouver ${l.label}`, lost, { certIds: [], projects: [{ name: `Projet ${l.label}`, skills: [l.key], tasks: [], github: true, proofTier: 1 }] });
      else if (l.criterion === "task") push(`task:${l.key}`, en ? `Complete the task ${l.label}` : `Réaliser la tâche ${l.label}`, lost, { certIds: [], projects: [{ name: `Projet : ${l.label}`, skills: [], tasks: [l.key], github: true, proofTier: 1 }] });
    }
  }
  return out;
}

export const rankTxt = (s: SimulationToolResult, lang: Lang = "fr") =>
  s.rankBefore !== null && s.rankAfter !== null && s.cohortSize !== null
    ? lang === "en" ? ` · rank ${s.rankBefore} → ${s.rankAfter} of ${s.cohortSize}` : ` · rang ${s.rankBefore}e → ${s.rankAfter}e sur ${s.cohortSize}`
    : s.offersImproved !== null ? lang === "en" ? ` · ${s.offersImproved} offer(s) improved` : ` · ${s.offersImproved} offre(s) améliorée(s)` : "";
const leverLine = (l: Lever, lang: Lang) => lang === "en"
  ? `${l.label}: +${fmt(l.sim.delta, lang)} pts on “${l.sim.offerTitle}”${rankTxt(l.sim, lang)}`
  : `${l.label} : +${fmt(l.sim.delta)} pts sur « ${l.sim.offerTitle} »${rankTxt(l.sim)}`;
const trendLine = (t: TrendLever, lang: Lang, radar: TrendsToolResult["radar"]) => lang === "en"
  ? `${t.label} — ${status(t.status, lang)}. ${explainTrend(t, radar, "en")} Your situation: ${coverageText(t.coverage, "en", t.kind)}.`
  : `${t.label} — ${t.status}. ${t.explanation} Votre situation : ${t.coverage.text}.`;

const TITLES: Record<Lang, Record<Intent, string>> = {
  fr: {
    trends: "Ce que les entreprises demandent de plus en plus", best_lever: "Votre meilleur levier pour gagner des places",
    plan_30: "Votre plan d'action PFE sur 30 jours", weaknesses: "Vos points faibles face aux offres ouvertes",
    offers: "Vos offres les plus compatibles", profile: "Synthèse de votre profil",
  },
  en: {
    trends: "What companies increasingly ask for", best_lever: "Your best lever to climb the ranking",
    plan_30: "Your 30-day PFE action plan", weaknesses: "Your weak spots against open offers",
    offers: "Your best-matching offers", profile: "Your profile at a glance",
  },
};

/** Composition déterministe de la réponse à partir des seuls résultats d'outils. */
export function composeAnswer(input: {
  intents: Intent[]; profile: ProfileSummary | null; trends: TrendsToolResult | null; offers: TopOffer[] | null;
  levers: Lever[]; combo: SimulationToolResult | null; simHref: (h: Hypothesis, applicationId: string | null) => string | null; lang?: Lang;
}): AgentAnswer {
  const { intents, profile, trends, offers, levers, combo } = input;
  const lang = input.lang ?? "fr";
  const en = lang === "en";
  const f = (n: number) => fmt(n, lang);
  const sections: AgentSection[] = [];
  const actions: AgentAction[] = [];
  const addAction = (label: string, h: Hypothesis | null, appId: string | null) => {
    if (!h || actions.length >= 4) return;
    const href = input.simHref(h, appId);
    if (href && !actions.some((a) => a.href === href)) actions.push({ label: en ? `Simulate “${label}” in What if...?` : `Simuler « ${label} » dans Et si... ?`, href });
  };
  const appId = profile?.applications.find((a) => a.status !== "accepted")?.id ?? profile?.applications[0]?.id ?? null;
  const summaries: string[] = [];

  for (const intent of intents) {
    if (intent === "trends") {
      const list = trends?.rising.length ? trends.rising : trends?.stable ?? [];
      const missing = list.filter((t) => !t.coverage.has);
      sections.push({
        heading: trends?.rising.length ? (en ? "What is becoming increasingly important in the PFE market" : "Ce qui devient de plus en plus important sur le marché PFE") : en ? "Stable PFE market priorities" : "Priorités stables du marché PFE",
        bullets: list.slice(0, 5).map((t) => trendLine(t, lang, trends!.radar)).concat(
          !trends ? [en ? "Trend radar unavailable for now." : "Radar indisponible pour le moment."]
            : !trends.radar.totalOffers ? [en ? "No open offer to analyse yet." : "Aucune offre ouverte à analyser pour l'instant."]
              : !trends.radar.history ? [en ? `Not enough history (${trends.radar.totalOffers} offer(s)): current priorities shown without measuring progress.` : `Historique insuffisant (${trends.radar.totalOffers} offre(s)) : priorités actuelles affichées sans mesure de progression.`] : []),
      });
      if (trends?.radar.totalOffers) {
        summaries.push(trends.rising.length
          ? en ? `Across ${trends.radar.totalOffers} open offer(s), ${trends.rising.length} item(s) are rising; you still miss ${missing.length}${missing[0] ? `, starting with ${missing[0].label}` : ""}.`
            : `Sur ${trends.radar.totalOffers} offre(s) ouverte(s), ${trends.rising.length} élément(s) progressent ; ${missing.length} vous manquent encore${missing[0] ? `, à commencer par ${missing[0].label}` : ""}.`
          : en ? `Across ${trends.radar.totalOffers} open offer(s), no marked rise: priorities are stable.` : `Sur ${trends.radar.totalOffers} offre(s) ouverte(s), aucune hausse marquée : les priorités restent stables.`);
      }
      for (const t of missing.slice(0, 2)) addAction(t.label, t.hypothesis, appId);
    }
    if (intent === "best_lever") {
      sections.push({
        heading: en ? "Your most profitable levers (simulated with the scoring engine)" : "Vos leviers les plus rentables (simulés avec le moteur de score)",
        bullets: levers.length ? levers.slice(0, 3).map((l) => `${leverLine(l, lang)}. ${en ? "Why" : "Pourquoi"} : ${l.why}`.replace("Why :", "Why:"))
          : [en ? "No simulated lever improves your score: your profile already covers the main criteria." : "Aucun levier simulé n'améliore votre score : votre profil couvre déjà les critères principaux."],
      });
      if (levers[0]) summaries.push(en ? `Your best lever: ${levers[0].label} (+${f(levers[0].sim.delta)} pts on “${levers[0].sim.offerTitle}”${rankTxt(levers[0].sim, lang)}).` : `Votre meilleur levier : ${levers[0].label} (+${fmt(levers[0].sim.delta)} pts sur « ${levers[0].sim.offerTitle} »${rankTxt(levers[0].sim)}).`);
      for (const l of levers.slice(0, 3)) addAction(l.label, l.hypothesis, l.sim.applicationId);
    }
    if (intent === "plan_30") {
      const [a, b, c] = levers;
      const bullets = en ? [
        a ? `Week 1: ${a.label} (+${f(a.sim.delta)} simulated pts). Publish the work in a public GitHub repository with a README.` : "Week 1: complete your profile (step 1) and add a project with a proof link.",
        b ? `Weeks 2 and 3: ${b.label} (+${f(b.sim.delta)} simulated pts). Add tests and at least 5 regular commits.` : "Weeks 2 and 3: strengthen your projects' proof (deployed demo, tests, regular commits).",
        c ? `Week 4: ${c.label} (+${f(c.sim.delta)} simulated pts), then rerun the simulator and apply to the best-matching offers.` : "Week 4: rerun the simulator and apply to the best-matching offers.",
      ] : [
        a ? `Semaine 1 : ${a.label} (+${fmt(a.sim.delta)} pts simulés). Publiez le travail dans un dépôt GitHub public avec README.` : "Semaine 1 : complétez votre profil (étape 1) et ajoutez un projet avec un lien de preuve.",
        b ? `Semaines 2 et 3 : ${b.label} (+${fmt(b.sim.delta)} pts simulés). Ajoutez des tests et au moins 5 commits réguliers.` : "Semaines 2 et 3 : renforcez les preuves de vos projets (démo déployée, tests, commits réguliers).",
        c ? `Semaine 4 : ${c.label} (+${fmt(c.sim.delta)} pts simulés), puis relancez le simulateur et postulez aux offres les plus compatibles.` : "Semaine 4 : relancez le simulateur et postulez aux offres les plus compatibles.",
      ];
      if (combo) bullets.push(en ? `Simulated cumulative gain of the week 1 to 3 levers: +${f(combo.delta)} pts${rankTxt(combo, lang)}.` : `Gain cumulé simulé des leviers des semaines 1 à 3 : +${fmt(combo.delta)} pts${rankTxt(combo)}.`);
      sections.push({ heading: en ? "30-day PFE action plan" : "Plan d'action PFE sur 30 jours", bullets });
      summaries.push(combo
        ? en ? `In 30 days, this plan is worth +${f(combo.delta)} simulated pts on “${combo.offerTitle}”${rankTxt(combo, lang)}.` : `En 30 jours, ce plan représente +${fmt(combo.delta)} pts simulés sur « ${combo.offerTitle} »${rankTxt(combo)}.`
        : a ? en ? `30-day plan built around ${a.label}.` : `Plan sur 30 jours construit autour de ${a.label}.` : en ? "30-day plan focused on completing and proving your profile." : "Plan sur 30 jours centré sur la complétude et les preuves de votre profil.");
      for (const l of [a, b, c]) if (l) addAction(l.label, l.hypothesis, l.sim.applicationId);
    }
    if (intent === "weaknesses") {
      const agg = new Map<string, { label: string; pts: number; offers: number; key: string }>();
      for (const o of offers ?? []) {
        for (const l of o.lost) {
          const e = agg.get(l.label) ?? { label: l.label, pts: 0, offers: 0, key: l.key };
          e.pts += l.pts;
          e.offers++;
          agg.set(l.label, e);
        }
      }
      const trendBy = new Map([...(trends?.rising ?? []), ...(trends?.stable ?? [])].map((t) => [t.key, t]));
      const list = [...agg.values()].sort((x, y) => y.pts - x.pts || x.label.localeCompare(y.label)).slice(0, 5);
      sections.push({
        heading: en ? "Your weak spots against open offers" : "Vos points faibles face aux offres ouvertes",
        bullets: list.length ? list.map((w) => {
          const t = trendBy.get(w.key);
          return en ? `${tr(w.label, lang)}: −${f(w.pts)} pts in total on ${w.offers} of your best-matching offer(s)${t ? ` · trend: ${status(t.status, lang).toLowerCase()}` : ""}.`
            : `${w.label} : −${fmt(w.pts)} pts au total sur ${w.offers} offre(s) parmi les plus compatibles${t ? ` · tendance ${t.status.toLowerCase()}` : ""}.`;
        }) : [en ? "No significant point loss on your best-matching offers." : "Aucune perte de points significative sur vos offres les plus compatibles."],
      });
      if (list[0]) summaries.push(en ? `Your main weak spot: ${tr(list[0].label, lang)} (−${f(list[0].pts)} pts on ${list[0].offers} offer(s)).` : `Votre principal point faible : ${list[0].label} (−${fmt(list[0].pts)} pts sur ${list[0].offers} offre(s)).`);
    }
    if (intent === "offers") {
      sections.push({
        heading: en ? "Best-matching open offers" : "Offres ouvertes les plus compatibles",
        bullets: (offers ?? []).map((o) => en
          ? `${o.title}${o.company ? ` (${o.company})` : ""}: ${Math.round(o.total)}%${o.lost[0] ? ` · main gap: ${tr(o.lost[0].label, lang)} (−${f(o.lost[0].pts)} pts)` : ""}${o.applicationId ? " · already applied" : ""}.`
          : `${o.title}${o.company ? ` (${o.company})` : ""} : ${Math.round(o.total)} %${o.lost[0] ? ` · principal manque : ${o.lost[0].label} (−${fmt(o.lost[0].pts)} pts)` : ""}${o.applicationId ? " · déjà candidat" : ""}.`),
      });
      if (offers?.[0]) summaries.push(en ? `Your best-matching offer: “${offers[0].title}” (${Math.round(offers[0].total)}%).` : `Votre offre la plus compatible : « ${offers[0].title} » (${Math.round(offers[0].total)} %).`);
    }
    if (intent === "profile" && profile) {
      const proven = profile.skills.filter((s) => s.proofTier <= 2).length;
      sections.push({
        heading: en ? "Your profile" : "Votre profil",
        bullets: en ? [
          `${profile.skills.length} skill(s), ${proven} of them proven at level 1 or 2.`,
          `${profile.projects.length} project(s), ${profile.certifications.length} certification(s), ${profile.experiences} experience(s) (${profile.experienceMonths} months).`,
          `${profile.applications.length} application(s).`,
        ] : [
          `${profile.skills.length} compétence(s), dont ${proven} prouvée(s) au niveau 1 ou 2.`,
          `${profile.projects.length} projet(s), ${profile.certifications.length} certification(s), ${profile.experiences} expérience(s) (${profile.experienceMonths} mois).`,
          `${profile.applications.length} candidature(s).`,
        ],
      });
      summaries.push(en ? `${profile.skills.length} skill(s), ${proven} proven, ${profile.projects.length} project(s).` : `${profile.skills.length} compétence(s) dont ${proven} prouvée(s), ${profile.projects.length} projet(s).`);
    }
  }
  if (profile && !profile.applications.length && intents.some((i) => i === "best_lever" || i === "plan_30" || i === "trends")) {
    sections.push(en
      ? { heading: "Going further", bullets: ["Apply to an offer to get your rank and test each lever in your application's “What if...?” simulator."] }
      : { heading: "Pour aller plus loin", bullets: ["Postulez à une offre pour obtenir votre rang et tester chaque levier dans le simulateur « Et si... ? » de votre candidature."] });
  }
  return {
    title: TITLES[lang][intents[0]],
    summary: summaries.join(" ") || (en ? "I don't have enough data yet to quantify a recommendation: complete your profile and come back." : "Je n'ai pas encore assez de données pour chiffrer une recommandation : complétez votre profil et revenez."),
    sections, actions,
  };
}

export type Tracer = <T>(id: ToolId, f: () => Promise<T>, detail?: (r: T) => string) => Promise<T | null>;

/** Traceur d'outils : durée, succès, détail ; un outil en échec ne fait jamais échouer la réponse. */
export function createTracer(now: () => number): { run: Tracer; trace: ToolTrace[] } {
  const trace: ToolTrace[] = [];
  const run: Tracer = async (id, f, detail) => {
    const s = now();
    try {
      const r = await f();
      trace.push({ id, label: TOOL_LABELS[id], ms: Math.round(now() - s), ok: true, detail: detail?.(r) });
      return r;
    } catch {
      trace.push({ id, label: TOOL_LABELS[id], ms: Math.round(now() - s), ok: false, detail: "indisponible" });
      return null;
    }
  };
  return { run, trace };
}
export const sortTrace = (t: ToolTrace[]) => t.sort((a, b) => TOOL_ORDER.indexOf(a.id) - TOOL_ORDER.indexOf(b.id));

/** Plan d'analyse (outils + composition) réutilisé par l'agent historique et la conversation. */
export async function executePlan(intents: Intent[], tools: AgentTools, opts: {
  simHref: (h: Hypothesis, applicationId: string | null) => string | null; lang?: Lang; run: Tracer;
}): Promise<{ answer: AgentAnswer; profile: ProfileSummary | null; levers: Lever[] }> {
  const lang = opts.lang ?? "fr";
  const { run } = opts;
  const need = new Set(intents.flatMap((i) => NEEDS[i]));
  const profile = await run("profile", () => tools.getStudentProfileSummary());
  const [trends, offers] = await Promise.all([
    need.has("trends") ? run("trends", () => tools.getMarketTrendsTool(), (r) => `${r.radar.totalOffers} offre(s) analysée(s)`) : Promise.resolve(null),
    need.has("offers") ? run("offers", () => tools.getTopMatchingOffersTool(3), (r) => `${r.length} offre(s)`) : Promise.resolve(null),
  ]);
  let levers: Lever[] = [];
  let combo: SimulationToolResult | null = null;
  if (need.has("whatif")) {
    const candidates = leverCandidates(trends, offers, lang).slice(0, MAX_SIMULATIONS);
    const sims = await run("whatif", async () => {
      const done = await Promise.all(candidates.map(async (c) => ({ ...c, sim: await tools.runWhatIfSimulationTool(c.hypothesis) })));
      const sorted = done.filter((l) => l.sim.delta > 1e-9).sort((a, b) => b.sim.delta - a.sim.delta || a.label.localeCompare(b.label));
      let cmb: SimulationToolResult | null = null;
      if (intents.includes("plan_30") && sorted.length >= 2) {
        const top = sorted.slice(0, 3);
        cmb = await tools.runWhatIfSimulationTool({ certIds: [...new Set(top.flatMap((l) => l.hypothesis.certIds))], projects: top.flatMap((l) => l.hypothesis.projects).slice(0, 5) });
      }
      return { sorted, cmb, count: candidates.length + (cmb ? 1 : 0) };
    }, (r) => `${r.count} simulation(s), aucune écriture`);
    levers = sims?.sorted ?? [];
    combo = sims?.cmb ?? null;
  }
  return { answer: composeAnswer({ intents, profile, trends, offers, levers, combo, simHref: opts.simHref, lang }), profile, levers };
}

/** Exécute le plan d'outils de l'intention, trace chaque outil et compose la réponse. */
export async function runAgent(question: string, tools: AgentTools, opts: {
  simHref: (h: Hypothesis, applicationId: string | null) => string | null;
  rephrase?: (text: string) => Promise<{ text: string; engine: Engine }>;
  now?: () => number;
  lang?: Lang;
}): Promise<AgentResult> {
  const now = opts.now ?? (() => performance.now());
  const t0 = now();
  const intents = detectIntents(question);
  const { run, trace } = createTracer(now);
  const { answer } = await executePlan(intents, tools, { simHref: opts.simHref, lang: opts.lang, run });
  const rephrased = opts.rephrase ? await opts.rephrase(answer.summary).catch(() => ({ text: answer.summary, engine: "local" as Engine })) : { text: answer.summary, engine: "local" as Engine };
  sortTrace(trace);
  return { question, intents, answer: { ...answer, summary: rephrased.text }, tools: trace, totalMs: Math.round(now() - t0), engine: rephrased.engine };
}
