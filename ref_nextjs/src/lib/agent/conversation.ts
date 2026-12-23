/**
 * Assistant conversationnel (phase 14) : multi-tours, bilingue FR / EN, au service de l'étudiant, du recruteur et du visiteur.
 * Déterministe et gratuit : salutations, petite conversation, base de connaissances, guide de page, recommandations
 * par poste, analyse chiffrée (outils en lecture seule). Aucun chiffre n'est inventé ; aucune écriture en base.
 */
import { normalizeKey } from "../import/normalize";
import { coverageText, explainTrend, TREND_STATUS_EN } from "../market";
import { detectRole, roleLabel } from "../roles";
import { ROLE_IDS, type RoleId } from "../roles-catalog";
import type { Hypothesis } from "../whatif";
import type { CompanyTools } from "./company";
import { offerTimeLabel } from "./company";
import { pageGuide } from "./guides";
import { knowledgeText, matchKnowledge, type Audience } from "./knowledge";
import { conversationLang, detectLang, type Lang } from "./lang";
import { createTracer, executePlan, explicitIntents, rankTxt, sortTrace, type AgentAction, type AgentAnswer, type AgentSection, type ToolTrace } from "./orchestrator";
import type { Engine } from "./rephrase";
import { PROVIDERS } from "@/config/ai";
import { TOOL_LABELS, type ToolId } from "./quick";
import type { RagSource, RagTrace } from "./rag-retriever";
import type { AgentTools, SimulationToolResult } from "./tools";
import type { ProfileFill } from "../prefill/chat";
import type { OfferDraft } from "../prefill/offer";
import { adviseOffer, applyActionsToDraft, describeAction, type OfferFormAction } from "./offer-actions";
import { mentorKind, type MentorKind, type MentorReply, type ProjectQuery, type ProjectReply } from "./mentor";
import type { ProjectSession } from "./project-inspector";
import { routeStudentTurn, type IntentOutcome, type IntentQuery } from "./intent";
import { isMarketQuestion, isOfferQuestion, marketStatsAnswer, offerSearchAnswer, type MarketStats, type OfferSearchResult } from "./offer-search";
import { CATEGORY_LABELS } from "../certifications/labels";

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type Suggestion = { label: string; message: string };
export type ConversationInput = {
  message: string; history: ChatMessage[]; targetRole: RoleId | null; audience: Audience; pathname?: string | null;
  /** Étudiant : dépôt déjà inspecté (fiche d'analyse), rejoué par le client à chaque tour. */
  project?: ProjectSession | null;
};
export type ConversationResult = {
  lang: Lang; targetRole: RoleId | null; roleChanged: boolean; kind: string;
  answer: AgentAnswer; suggestions: Suggestion[]; tools: ToolTrace[]; totalMs: number; engine: Engine;
  /** Étudiant : compétences, projets, certifications repérés dans le message (à confirmer en 1 clic). */
  profileFill?: ProfileFill | null;
  /** Recruteur : brouillon d'offre extrait d'une description écrite ou dictée. */
  offerFill?: OfferDraft | null;
  /** Recruteur : actions typées à appliquer au brouillon du formulaire (relecture avant enregistrement). */
  formActions?: OfferFormAction[] | null;
  /** Étudiant : projet inspecté à garder en mémoire pour les tours suivants (null / absent : inchangé). */
  project?: ProjectSession | null;
  /** Étudiant : routage sémantique de ce tour (intention, confiance, source, raison), pour les journaux et le débogage. */
  routing?: RoutingInfo | null;
  /** Motif exact du passage au moteur local (modèle en 404, quota 429, clé absente, délai...) ; null si aucun appel LLM n'a échoué. */
  fallbackReason?: string | null;
};
export type RoutingInfo = { intent: string; confidence: number; source: "llm" | "local" | "rule"; provider?: string; target: string | null; focusTopic: string | null; wantsCodeDetail: boolean; reasoning: string; route: string; ms: number };
export type ConversationDeps = {
  /** Extraction déterministe du profil depuis un message (lecture seule ; rien n'est enregistré). */
  extractProfile?: (message: string) => Promise<ProfileFill | null>;
  /** Extraction déterministe d'une offre depuis une description (lecture seule). */
  extractOffer?: (message: string) => Promise<OfferDraft | null>;
  /** Commande de modification du formulaire d'offre -> actions typées (vide si ce n'est pas une commande). */
  offerCommand?: (message: string) => Promise<OfferFormAction[]>;
  /** Étudiant : recherche / comparaison / écart sur les offres réelles publiées (RLS). */
  searchOffers?: (message: string) => Promise<OfferSearchResult | null>;
  /** Étudiant : fréquences et tendances réelles des outils, villes, domaines et entreprises. */
  marketStats?: (message: string) => Promise<MarketStats | null>;
  /** Étudiant : mentor GitHub / architecture / code et simulation d'entretien (réponses longues en Markdown). */
  mentor?: (q: { kind: MentorKind; message: string; history: ChatMessage[]; lang: Lang; targetRole: RoleId | null }) => Promise<MentorReply | null>;
  /** Étudiant : inspection de dépôt GitHub (URL, lien du profil, code collé), explication et entretien sur le projet. */
  project?: (q: ProjectQuery) => Promise<ProjectReply | null>;
  /** Étudiant : classifieur d'intention (LLM structuré avec repli local). Absent : routeur local déterministe. */
  classify?: (q: IntentQuery) => Promise<IntentOutcome>;
  /** Brouillon d'offre en cours côté navigateur (null : aucun) ; undefined : pas sur un formulaire. */
  offerDraft?: OfferDraft | null;
  makeTools?: (role: RoleId | null) => AgentTools;
  companyTools?: CompanyTools | null;
  simHref: (h: Hypothesis, applicationId: string | null) => string | null;
  rephrase?: (text: string) => Promise<{ text: string; engine: Engine }>;
  /**
   * RAG + LLM facultatif (Groq) : contexte récupéré sous RLS puis rédaction ancrée. null => moteur local.
   * Jamais appelé pour une simple salutation, un remerciement ou un choix de poste (réponse instantanée, 0 token).
   */
  generate?: (q: RagQuery) => Promise<RagGeneration | RagFailure | null>;
  now?: () => number;
};
export type RagQuery = { message: string; history: ChatMessage[]; lang: Lang; targetRole: RoleId | null; audience: Audience; pathname: string | null };
/** `engine` : fournisseur qui a réellement répondu (défaut : groq, compatibilité). */
export type RagGeneration = { answer: AgentAnswer; trace: RagTrace[]; ms: number; engine?: Exclude<Engine, "local" | "ollama">; retrievalMs?: number };
/** Échec de la génération : durée perdue et raison exacte (clé absente, 404, quota, délai, réponse rejetée) ; le moteur local prend le relais. */
export type RagFailure = { failure: { ms: number; reason: string } };
const RAG_TOOL: Record<RagSource, ToolId> = {
  profile: "profile", market: "market", trends: "trends", role: "role", whatif: "whatif", company: "company", knowledge: "knowledge", guide: "knowledge",
};

const GREETING = /^(hi|hello|hey|hiya|yo|bonjour|bonsoir|salut|coucou|slt|bjr|salam|hola|good (morning|afternoon|evening))(?![a-z])/;
const SMALLTALK = /(?<![a-z])(ca va|comment vas|comment tu vas|tu vas bien|how are you|how's it going|how is it going|how do you do|quoi de neuf|what's up|whats up)(?![a-z])/;
const THANKS = /(?<![a-z])(merci|thanks|thank you|thx|cimer)(?![a-z])/;
const BYE = /(?<![a-z])(au revoir|a bientot|bye|goodbye|see you|bonne journee|bonne soiree)(?![a-z])/;
const IDENTITY = /(qui es.tu|t.es qui|tu es qui|who are you|what are you|what can you do|que (peux|sais).tu faire|tu fais quoi|tu sers a quoi|what do you do|tes capacites|your capabilities)/;
const PAGE_HELP = /(que (dois.je|faire) (ici|sur cette page)|cette page|this page|what (do i|should i) do here|par ou commencer|where do i start|comment utiliser|how do i use|guide.moi|guide me|aide.moi|help me)/;
const CERT_Q = /certif/;
const PROJECT_Q = /(?<![a-z])(projets?|projects?|idee|idees|idea|ideas)(?![a-z])/;
const SKILL_Q = /(competence|skill|technolog|outil|tools?(?![a-z])|apprendre|learn|roadmap|parcours|feuille de route|stack|recommand)/;
const ROLE_ASKED = /(quel poste|quel domaine|which (pfe )?position|which role|which tech domain|tech domain|poste pfe|pfe position)/;
const CHANGE_ROLE = /(changer de poste|autre poste|change (my )?(role|position)|another (role|position))/;
const COMPANY_STATUS = /(mes offres|my offers|statut|status|combien de (candidat|candidature)|how many (candidates|applicants|applications)|candidatures? recues|applications? received|tableau de bord|dashboard|overview|bilan|resume de mes)/;
const OFFER_ADVICE = /(manque|manquant|amelior|conseil|verifie|check|review|missing|improve|optimis|que penses|ton avis|complet|relis|explique les reglages|quoi ajouter)/;
const COMPANY_IMPROVE = /(ameliorer|improve|optimi|attirer|attract|mieux cibler|better target|conseil|advice|recommand|tendance|trend|marche|market)/;

const f1 = (n: number, lang: Lang) => (lang === "fr" ? n.toFixed(1).replace(".", ",") : n.toFixed(1));

function roleChips(lang: Lang): Suggestion[] {
  return ROLE_IDS.map((id) => ({ label: roleLabel(id, lang), message: lang === "en" ? `I'm targeting a ${roleLabel(id, "en")} PFE` : `Je vise un PFE ${roleLabel(id, "fr")}` }));
}
function studentChips(lang: Lang, role: RoleId | null): Suggestion[] {
  if (!role) return roleChips(lang);
  const r = roleLabel(role, lang);
  return lang === "en" ? [
    { label: `Certifications for ${r}`, message: `Which certifications for ${r}?` },
    { label: "Project idea", message: `A project idea for ${r}` },
    { label: "30-day plan", message: "Build my 30-day PFE action plan" },
    { label: "My weak spots", message: "Analyse my weak spots against open offers" },
    { label: "Change position", message: "I want to change position" },
  ] : [
    { label: `Certifications ${r}`, message: `Quelles certifications pour ${r} ?` },
    { label: "Idée de projet", message: `Une idée de projet pour ${r}` },
    { label: "Plan sur 30 jours", message: "Construis mon plan d'action PFE sur 30 jours" },
    { label: "Mes points faibles", message: "Analyse mes points faibles face aux offres ouvertes" },
    { label: "Changer de poste", message: "Je veux changer de poste" },
  ];
}
function guestChips(lang: Lang): Suggestion[] {
  const en = lang === "en";
  return [
    { label: en ? "How does it work?" : "Comment ça marche ?", message: en ? "How does the platform work?" : "Comment fonctionne la plateforme ?" },
    { label: en ? "How is the score computed?" : "Comment est calculé le score ?", message: en ? "How is the score computed?" : "Comment est calculé le score ?" },
  ];
}
function companyChips(lang: Lang): Suggestion[] {
  return lang === "en" ? [
    { label: "My offers overview", message: "Give me an overview of my offers" },
    { label: "Improve my offer", message: "How can I improve my offer?" },
    { label: "Set the weights", message: "How should I set the weights?" },
    { label: "Fair selection", message: "How do I select candidates fairly?" },
  ] : [
    { label: "Bilan de mes offres", message: "Fais le bilan de mes offres" },
    { label: "Améliorer mon offre", message: "Comment améliorer mon offre ?" },
    { label: "Régler les pondérations", message: "Comment régler les pondérations ?" },
    { label: "Sélection équitable", message: "Comment sélectionner les candidats équitablement ?" },
  ];
}

const askRole = (lang: Lang) => lang === "en"
  ? "Which PFE position or tech domain would you like recommendations for today (e.g., Full-Stack, Data/AI, DevOps, Cybersecurity)?"
  : "Pour quel poste ou domaine PFE souhaites-tu des recommandations aujourd'hui ?";
const plain = (title: string, summary: string, sections: AgentSection[] = [], actions: AgentAction[] = []): AgentAnswer => ({ title, summary, sections, actions });

/** Réponse ciblée sur un poste : compétences clés, certifications, projets, tendances et feuille de route. */
async function roleAnswer(role: RoleId, tools: AgentTools, lang: Lang, focus: "all" | "certs" | "projects" | "skills", run: ReturnType<typeof createTracer>["run"], simHref: ConversationDeps["simHref"]): Promise<AgentAnswer> {
  const en = lang === "en";
  const label = roleLabel(role, lang);
  const reco = tools.getRoleRecommendationsTool ? await run("role", () => tools.getRoleRecommendationsTool!(lang), (r) => `${r.totalOffers} offre(s) du poste`) : null;
  const profile = await run("profile", () => tools.getStudentProfileSummary());
  const appId = profile?.applications.find((a) => a.status !== "accepted")?.id ?? profile?.applications[0]?.id ?? null;
  if (!reco) return plain(en ? `Recommendations: ${label}` : `Recommandations : ${label}`, en ? "I could not load the offers for this position right now. Try again in a moment." : "Je n'ai pas pu charger les offres de ce poste pour le moment. Réessayez dans un instant.");

  // Gains réels sur votre candidature (rang) pour les deux leviers phares.
  const top: { label: string; h: Hypothesis }[] = [];
  if (reco.certifications[0]) top.push({ label: reco.certifications[0].cert.name, h: reco.certifications[0].hypothesis });
  if (reco.projects[0]) top.push({ label: reco.projects[0].title, h: reco.projects[0].hypothesis });
  const sims = top.length && appId ? await run("whatif", () => Promise.all(top.map((t) => tools.runWhatIfSimulationTool(t.h, appId))), (r) => `${r.length} simulation(s), aucune écriture`) : null;
  const simOf = (i: number): SimulationToolResult | null => sims?.[i] ?? null;

  const skills = reco.keySkills.slice(0, 6);
  const has = skills.filter((s) => s.coverage.has && (s.coverage.proofTier ?? 1) <= 2).length;
  const sections: AgentSection[] = [];
  const pct = (x: number) => (en ? `${Math.round(x * 100)}%` : `${Math.round(x * 100)} %`);
  const skillSec: AgentSection = {
    heading: en ? `Key skills for ${label}` : `Compétences clés pour ${label}`,
    bullets: skills.map((s) => en
      ? `${s.label} — requested in ${pct(s.share)} of the position's offers${s.requiredIn ? `, required ${s.requiredIn} time(s)` : ""} · ${coverageText(s.coverage, "en")}`
      : `${s.label} — demandée dans ${pct(s.share)} des offres du poste${s.requiredIn ? `, indispensable ${s.requiredIn} fois` : ""} · ${s.coverage.text}`),
  };
  const certSec: AgentSection = {
    heading: en ? "Most profitable certifications" : "Certifications les plus rentables",
    bullets: reco.certifications.length ? reco.certifications.slice(0, 3).map((c, i) => {
      const sim = i === 0 ? simOf(0) : null;
      return en
        ? `${c.cert.name} (${c.cert.issuer ?? c.cert.issuer_id}): +${f1(c.avgGain, lang)} pts on average, up to +${f1(c.maxGain, lang)}, ${c.offersImproved} offer(s) improved${sim ? `${rankTxt(sim, "en")} on “${sim.offerTitle}”` : ""}.`
        : `${c.cert.name} (${c.cert.issuer ?? c.cert.issuer_id}) : +${f1(c.avgGain, lang)} pts en moyenne, jusqu'à +${f1(c.maxGain, lang)}, ${c.offersImproved} offre(s) améliorée(s)${sim ? `${rankTxt(sim)} sur « ${sim.offerTitle} »` : ""}.`;
    }) : [en ? "No certification would raise your score on this position's offers (certifications stay optional)." : "Aucune certification n'augmenterait votre score sur les offres de ce poste (les certifications restent facultatives)."],
  };
  const projSec: AgentSection = {
    heading: en ? "Concrete project ideas" : "Idées de projets concrets",
    bullets: reco.projects.length ? reco.projects.slice(0, 2).flatMap((p, i) => {
      const sim = i === 0 ? simOf(reco.certifications[0] ? 1 : 0) : null;
      const sk = p.skills.map((s) => s.label).join(", ");
      return [en
        ? `${p.title}: ${p.scope}${sk ? ` Skills: ${sk}.` : ""} +${f1(p.avgGain, lang)} pts on average${sim ? `${rankTxt(sim, "en")}` : ""} · effort ${p.effort}.`
        : `${p.title} : ${p.scope}${sk ? ` Compétences : ${sk}.` : ""} +${f1(p.avgGain, lang)} pts en moyenne${sim ? `${rankTxt(sim)}` : ""} · effort ${p.effort}.`];
    }).concat(reco.projects[0] ? [en ? `Proof to provide: ${reco.projects[0].deliverables.slice(0, 3).join(" · ")}.` : `Preuves à fournir : ${reco.projects[0].deliverables.slice(0, 3).join(" · ")}.`] : [])
      : [en ? "Your projects already cover this position's most requested skills." : "Vos projets couvrent déjà les compétences les plus demandées pour ce poste."],
  };
  const trendSec: AgentSection = {
    heading: en ? "What is rising for this position" : "Ce qui monte pour ce poste",
    bullets: reco.trends.slice(0, 3).map((t) => en
      ? `${t.label} — ${TREND_STATUS_EN[t.status]}. ${explainTrend(t, { history: reco.radarHistory, totalOffers: reco.totalOffers }, "en")}`
      : `${t.label} — ${t.status}. ${explainTrend(t, { history: reco.radarHistory, totalOffers: reco.totalOffers })}`),
  };
  const roadSec: AgentSection = { heading: en ? "Learning roadmap (general knowledge)" : "Feuille de route d'apprentissage (connaissances générales)", bullets: reco.roadmap.map((r) => r[lang]) };

  const order = focus === "certs" ? [certSec, skillSec, projSec] : focus === "projects" ? [projSec, skillSec, certSec] : focus === "skills" ? [skillSec, roadSec, projSec] : [skillSec, certSec, projSec, trendSec];
  sections.push(...order.filter((s) => s.bullets.length));
  if (focus !== "skills") sections.push(roadSec);

  const actions: AgentAction[] = [];
  const add = (lbl: string, h: Hypothesis) => {
    const href = simHref(h, appId);
    if (href && actions.length < 3 && !actions.some((a) => a.href === href)) actions.push({ label: en ? `Simulate “${lbl}” in What if...?` : `Simuler « ${lbl} » dans Et si... ?`, href });
  };
  if (reco.certifications[0]) add(reco.certifications[0].cert.name, reco.certifications[0].hypothesis);
  if (reco.projects[0]) add(reco.projects[0].title, reco.projects[0].hypothesis);
  const missingSkill = skills.find((s) => !s.coverage.has);
  if (missingSkill) add(missingSkill.label, { certIds: [], projects: [{ name: `Projet ${missingSkill.label}`, skills: [missingSkill.skill_id], tasks: [], github: true, proofTier: 1 }] });
  if (!appId) sections.push({ heading: en ? "Going further" : "Pour aller plus loin", bullets: [en ? "Apply to one of these offers to get your rank and simulate each lever on your application." : "Postulez à l'une de ces offres pour obtenir votre rang et simuler chaque levier sur votre candidature."] });

  const scope = reco.mode === "exact"
    ? (en ? `${reco.totalOffers} open offer(s) match this position` : `${reco.totalOffers} offre(s) ouverte(s) correspondent à ce poste`)
    : reco.mode === "closest" ? (en ? `few offers carry exactly this title, so I used the ${reco.totalOffers} closest offer(s)` : `peu d'offres portent exactement ce nom : j'ai pris les ${reco.totalOffers} offre(s) les plus proches`)
      : (en ? "no open offer matches this position yet, so these are general market priorities" : "aucune offre ouverte ne correspond encore à ce poste : voici les priorités générales du marché");
  const c0 = reco.certifications[0];
  const p0 = reco.projects[0];
  const summary = en
    ? `For ${label}, ${scope}. Top skills: ${skills.slice(0, 3).map((s) => s.label).join(", ") || "—"}; you already master ${has} of ${skills.length}.${c0 ? ` Most profitable certification: ${c0.cert.name} (+${f1(c0.avgGain, lang)} pts on average).` : ""}${p0 ? ` Suggested project: ${p0.title} (+${f1(p0.avgGain, lang)} pts).` : ""}`
    : `Pour ${label}, ${scope}. Compétences prioritaires : ${skills.slice(0, 3).map((s) => s.label).join(", ") || "—"} ; vous en maîtrisez déjà ${has} sur ${skills.length}.${c0 ? ` Certification la plus rentable : ${c0.cert.name} (+${f1(c0.avgGain, lang)} pts en moyenne).` : ""}${p0 ? ` Projet conseillé : ${p0.title} (+${f1(p0.avgGain, lang)} pts).` : ""}`;
  return plain(en ? `Targeted recommendations: ${label}` : `Recommandations ciblées : ${label}`, summary, sections, actions);
}

const count = (n: number, fr: string, en: string, lang: Lang) => `${n} ${lang === "en" ? en : fr}${n > 1 ? "s" : ""}`;
const andList = (xs: string[], lang: Lang) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ${lang === "en" ? "and" : "et"} ${xs.at(-1)}`);

/** Réponse « profil pré-rempli » : ce qui a été repéré ; l'enregistrement se fait en 1 clic sous la réponse. */
export function profileFillAnswer(f: ProfileFill, lang: Lang): AgentAnswer {
  const en = lang === "en";
  const found = [
    f.skills.length ? count(f.skills.length, "compétence", "skill", lang) : null,
    f.projects.length ? count(f.projects.length, "projet", "project", lang) : null,
    f.certifications.length + (f.otherCertifications?.length ?? 0) ? count(f.certifications.length + (f.otherCertifications?.length ?? 0), "certification", "certification", lang) : null,
  ].filter((x): x is string => Boolean(x));
  const sections: AgentSection[] = [];
  if (f.skills.length) sections.push({ heading: en ? "Skills" : "Compétences", bullets: [f.skills.map((s) => s.label).join(", ")] });
  if (f.projects.length) sections.push({ heading: en ? "Projects" : "Projets", bullets: f.projects.map((p) => `${p.name}${p.source_url ? (en ? " (GitHub link: proof level 1)" : " (lien GitHub : preuve niveau 1)") : ""}`) });
  if (f.certifications.length || f.otherCertifications?.length) sections.push({ heading: "Certifications", bullets: [...f.certifications.map((c) => c.name), ...(f.otherCertifications ?? []).map((n) => `${n} (${en ? "incomplete: issuer, date, ID" : "incomplet : organisme, date, identifiant"})`)] });
  if (f.targetRole) sections.push({ heading: en ? "Goal" : "Objectif", bullets: [roleLabel(f.targetRole, lang)] });
  return {
    title: en ? "Your profile, pre-filled" : "Ton profil, pré-rempli",
    summary: en
      ? `I found ${andList(found, lang)}. Check them below and save in one click: nothing is added without your confirmation.`
      : `J'ai repéré ${andList(found, lang)}. Vérifie ci-dessous et enregistre en 1 clic : rien n'est ajouté sans ta confirmation.`,
    sections,
    actions: [],
  };
}

/** Réponse « offre pré-remplie » (recruteur). */
export function offerFillAnswer(d: OfferDraft, lang: Lang): AgentAnswer {
  const en = lang === "en";
  const dash = "—";
  return {
    title: en ? "Offer pre-filled" : "Offre pré-remplie",
    summary: en
      ? "I extracted the offer fields from your description. Open the pre-filled form to check and save it."
      : "J'ai extrait les champs de l'offre depuis votre description. Ouvrez le formulaire pré-rempli pour vérifier et enregistrer.",
    sections: [{
      heading: en ? "Detected fields" : "Champs détectés",
      bullets: [
        `${en ? "Title" : "Intitulé"} : ${d.title ?? dash}`,
        `${en ? "City" : "Ville"} : ${d.city ?? dash} · ${d.duration_months ?? "?"} ${en ? "months" : "mois"} · ${d.positions ?? 1} ${en ? "position(s)" : "poste(s)"}`,
        `${en ? "Domain" : "Domaine"} : ${d.domain_category_id ? CATEGORY_LABELS[d.domain_category_id] : dash}`,
        `${en ? "Required tools" : "Outils indispensables"} : ${d.required_tools.map((t) => t.label).join(", ") || dash}`,
        `${en ? "Nice-to-have tools" : "Outils souhaitables"} : ${d.desired_tools.map((t) => t.label).join(", ") || dash}`,
      ],
    }],
    actions: [],
  };
}

/** Tour de conversation complet : langue, poste cible, type de message, outils, réponse et suggestions. */
export async function runConversation(input: ConversationInput, deps: ConversationDeps): Promise<ConversationResult> {
  const now = deps.now ?? (() => performance.now());
  const t0 = now();
  const { run, trace } = createTracer(now);
  const message = input.message.trim();
  const n = normalizeKey(message);
  const lang = detectLang(message, conversationLang(input.history));
  const en = lang === "en";
  const audience = input.audience;
  const lastAssistant = normalizeKey([...input.history].reverse().find((m) => m.role === "assistant")?.content ?? "");
  const expectingRole = ROLE_ASKED.test(lastAssistant);
  const greeting = GREETING.test(n);
  const hello = en ? "Hi! " : "Bonjour ! ";
  let formActions: OfferFormAction[] | null = null;
  // Routage sémantique de ce tour et raison exacte d'un éventuel repli local (exposés dans le résultat et la trace).
  let routing: RoutingInfo | null = null;
  let llmFailure: string | null = null;
  const finish = async (kind: string, answer: AgentAnswer, suggestions: Suggestion[], targetRole: RoleId | null, roleChanged = false): Promise<ConversationResult> => {
    const rephrased = deps.rephrase && answer.sections.length ? await deps.rephrase(answer.summary).catch(() => ({ text: answer.summary, engine: "local" as Engine })) : { text: answer.summary, engine: "local" as Engine };
    sortTrace(trace);
    return { lang, targetRole, roleChanged, kind, answer: { ...answer, summary: rephrased.text }, suggestions, tools: trace, totalMs: Math.round(now() - t0), engine: rephrased.engine, profileFill, offerFill, formActions, routing, fallbackReason: rephrased.engine === "local" ? llmFailure : null };
  };

  // ---------------- Remplissage automatique (profil étudiant, offre recruteur) ----------------
  const profileFill = audience === "student" && deps.extractProfile ? await deps.extractProfile(message).catch(() => null) : null;
  const offerFill = audience === "company" && deps.extractOffer ? await deps.extractOffer(message).catch(() => null) : null;
  // Simple description (sans question) : réponse immédiate et locale, sans appel LLM.
  const statementOnly = !/\?/.test(message) && !explicitIntents(message).length;
  if (profileFill && statementOnly) {
    const found = detectRole(message);
    const role = found ?? input.targetRole ?? null;
    return finish("profile_fill", profileFillAnswer(profileFill, lang), studentChips(lang, role), role, Boolean(found && found !== input.targetRole));
  }
  if (offerFill && statementOnly) {
    formActions = [{ type: "fill", draft: offerFill }];
    return finish("offer_fill", offerFillAnswer(offerFill, lang), companyChips(lang), null);
  }
  // Recruteur : commande sur le formulaire (« mets le titre en ... », « ajoute Docker en bonus », « étape 4 »).
  if (audience === "company" && deps.offerCommand && !offerFill) {
    const acts = await deps.offerCommand(message).catch(() => [] as OfferFormAction[]);
    if (acts.length) {
      formActions = acts;
      const adv = adviseOffer(applyActionsToDraft(deps.offerDraft ?? null, acts), lang);
      return finish("offer_actions", plain(
        en ? "Form updated" : "Formulaire mis à jour",
        en ? "Changes applied to the form draft. Review them, then save the step." : "Modifications appliquées au brouillon du formulaire. Relisez-les, puis enregistrez l'étape.",
        [{ heading: en ? "Applied" : "Appliqué", bullets: acts.map((a) => describeAction(a, lang)) },
          ...(adv.missing.length ? [{ heading: en ? "Still missing" : "Encore manquant", bullets: adv.missing }] : [])],
      ), companyChips(lang), null);
    }
  }
  // Recruteur : conseil sur l'offre en cours (champs manquants, améliorations).
  if (audience === "company" && deps.offerDraft !== undefined && OFFER_ADVICE.test(n)) {
    const adv = adviseOffer(deps.offerDraft, lang);
    if (!deps.offerDraft) {
      return finish("offer_advice", plain(en ? "No draft yet" : "Pas encore de brouillon", en ? "Describe or dictate the offer here, or fill step 1: I will then check what is missing." : "Décrivez ou dictez l'offre ici, ou remplissez l'étape 1 : je vérifierai ensuite ce qui manque."), companyChips(lang), null);
    }
    const sections = [
      ...(adv.missing.length ? [{ heading: en ? "Missing fields" : "Champs manquants", bullets: adv.missing }] : []),
      ...(adv.tips.length ? [{ heading: en ? "To improve" : "À améliorer", bullets: adv.tips }] : []),
    ];
    return finish("offer_advice", plain(
      en ? "Offer review" : "Revue de l'offre",
      sections.length ? (en ? `${adv.missing.length} missing field(s), ${adv.tips.length} suggestion(s). Tell me what to change and I will update the form.` : `${adv.missing.length} champ(s) manquant(s), ${adv.tips.length} suggestion(s). Dites-moi quoi modifier et je mets à jour le formulaire.`)
        : (en ? "The offer looks complete. You can save it." : "L'offre semble complète. Vous pouvez l'enregistrer."),
      sections,
    ), companyChips(lang), null);
  }

  // ---------------- Étudiant : inspection d'un dépôt, explication et entretien sur le vrai code ----------------
  // Le routage sémantique décide : projet (session collante), demande du lien / nom du projet, ou flux historique (marché, offres, RAG, poste).
  let llmDown = false;
  if (audience === "student" && (deps.project || deps.classify)) {
    const words = n.split(" ").filter(Boolean).length;
    const skip = (greeting && words <= 3) || ((SMALLTALK.test(n) || THANKS.test(n) || BYE.test(n)) && words <= 6) || CHANGE_ROLE.test(n) || IDENTITY.test(n) || PAGE_HELP.test(n)
      || (expectingRole && words <= 4) || (detectRole(message) !== null && words <= 4);
    const decision = await routeStudentTurn({ message, history: input.history, session: input.project ?? null, targetRole: input.targetRole ?? null }, { skip, classify: deps.classify });
    const oc = decision.outcome;
    if (oc) {
      const r = decision.result ?? oc.result;
      routing = { intent: r.intent, confidence: r.confidence, source: oc.source, provider: oc.provider, target: r.targetRepoOrProjectName, focusTopic: r.focusTopic, wantsCodeDetail: r.wantsCodeDetail, reasoning: r.shortReasoning, route: decision.route.kind, ms: oc.ms };
      trace.push({ id: "intent", label: TOOL_LABELS.intent, ms: oc.ms, ok: oc.fallbackReason === null,
        detail: `${r.intent} (${r.confidence.toFixed(2)}) · ${oc.source === "llm" ? `${oc.provider}` : en ? "local rules" : "règles locales"}${oc.fallbackReason ? ` · ${en ? "LLM unavailable" : "LLM indisponible"} : ${oc.fallbackReason}` : ""}` });
      if (oc.fallbackReason) llmFailure = oc.fallbackReason;
      llmDown = oc.llmDown;
    } else if (decision.route.kind === "project") {
      const hi = decision.route.turn.hint;
      routing = { intent: hi?.intent ?? "project", confidence: 1, source: "rule", target: decision.route.turn.name ?? (decision.route.turn.ref ? `${decision.route.turn.ref.owner}/${decision.route.turn.ref.repo}` : null), focusTopic: null, wantsCodeDetail: hi?.wantsCodeDetail ?? false, reasoning: decision.reason, route: "project", ms: 0 };
    }
    if (decision.route.kind === "ask_project") {
      return finish("project_clarify", plain(en ? "Which project should I look at?" : "Quel projet dois-je regarder ?", en
        ? "I have no active project yet. Send me the GitHub link (https://github.com/owner/repo or owner/repo) or the project name, and I will analyse it before answering."
        : "Je n'ai pas encore de projet actif. Envoie-moi le lien GitHub (https://github.com/owner/repo ou owner/repo) ou le nom du projet, et je l'analyse avant de répondre."),
      [{ label: en ? "Analyze my GitHub repo" : "Analyser mon dépôt GitHub", message: en ? "Analyze my GitHub repo" : "Analyse mon dépôt GitHub" }], input.targetRole ?? null);
    }
    if (decision.route.kind === "project" && deps.project) {
      const turn = decision.route.turn;
      const s = now();
      const out = await deps.project({ mode: turn.mode, message, history: input.history, lang, session: input.project ?? null, ref: turn.ref, pasted: turn.pasted, answering: turn.answering, projectName: turn.name ?? null, hint: turn.hint ?? null })
        .catch((e) => { console.warn("[assistant] tour projet en erreur :", (e as Error)?.message ?? e); return null; });
      if (out) {
        for (const tr of out.traces) trace.push({ id: "inspector", label: tr.label, ms: tr.ms, ok: tr.ok, detail: tr.detail });
        const spent = out.traces.reduce((sum, tr) => sum + tr.ms, 0);
        const coachId = turn.mode === "interview" ? "interview" : "mentor";
        trace.push({ id: coachId, label: TOOL_LABELS[coachId], ms: Math.max(0, Math.round(now() - s) - spent), ok: true });
        sortTrace(trace);
        const chips: Suggestion[] = turn.mode === "interview"
          ? [{ label: en ? "Stop the interview" : "Terminer l'entretien", message: "stop" }]
          : out.session ? [
            { label: en ? "Simulate a technical interview" : "Simuler un entretien technique", message: en ? "Simulate a technical interview on my GitHub repo" : "Simule un entretien technique sur mon dépôt GitHub" },
            { label: en ? "Explain the architecture" : "Expliquer l'architecture", message: en ? "Explain the architecture of my project" : "Explique l'architecture de mon projet" },
          ] : [];
        const why = out.engine === "local" ? out.fallbackReason ?? llmFailure : null;
        if (out.fallbackReason) llmFailure = out.fallbackReason;
        return { lang, targetRole: input.targetRole ?? null, roleChanged: false, kind: `project_${turn.mode}`, answer: out.answer, suggestions: chips, tools: trace, totalMs: Math.round(now() - t0), engine: out.engine, project: out.session, routing, fallbackReason: why };
      }
      // Jamais de fuite vers les recommandations par poste : un projet est en jeu, on le dit.
      return finish("project_error", plain(en ? "Project unavailable" : "Projet indisponible", en ? "I could not process this project right now. Retry, or send the repository URL again." : "Je n'ai pas pu traiter ce projet pour le moment. Réessaie, ou renvoie l'URL du dépôt."), [], input.targetRole ?? null);
    }
  }
  // ---------------- Étudiant : mentor GitHub, code, simulation d'entretien ----------------
  if (audience === "student" && deps.mentor) {
    const kind = mentorKind(message, input.history);
    if (kind === "interview_stop") {
      return finish("interview_end", plain(en ? "Interview finished" : "Entretien terminé", en ? "Well done. Ask me to “simulate an interview” again whenever you want, or for a project idea to strengthen your weak points." : "Bravo pour l'exercice. Redemande-moi « simule un entretien » quand tu veux, ou une idée de projet pour renforcer tes points faibles."), studentChips(lang, input.targetRole ?? null), input.targetRole ?? null);
    }
    if (kind) {
      const s = now();
      const out = await deps.mentor({ kind, message, history: input.history, lang, targetRole: input.targetRole ?? null }).catch(() => null);
      if (out) {
        trace.push({ id: "market", label: TOOL_LABELS.market, ms: 0, ok: true });
        trace.push({ id: kind === "interview" ? "interview" : "mentor", label: TOOL_LABELS[kind === "interview" ? "interview" : "mentor"], ms: Math.round(now() - s), ok: true });
        sortTrace(trace);
        const chips: Suggestion[] = kind === "interview"
          ? [{ label: en ? "Stop the interview" : "Terminer l'entretien", message: "stop" }]
          : [
            { label: en ? "Simulate an interview" : "Simuler un entretien", message: en ? "Simulate a technical interview on my project" : "Simule un entretien technique sur mon projet" },
            { label: en ? "Another idea" : "Une autre idée", message: en ? "Suggest another GitHub project idea" : "Propose-moi une autre idée de projet GitHub" },
          ];
        return { lang, targetRole: input.targetRole ?? null, roleChanged: false, kind: `mentor_${kind}`, answer: out.answer, suggestions: chips, tools: trace, totalMs: Math.round(now() - t0), engine: out.engine };
      }
    }
  }

  // ---------------- Étudiant : marché réel (fréquences, tendances, répartition) ----------------
  if (audience === "student" && deps.marketStats && isMarketQuestion(message)) {
    const stats = await deps.marketStats(message).catch(() => null);
    if (stats?.total) {
      await run("market", async () => stats, (s) => `${s.total} offre(s)`);
      return finish("market_stats", marketStatsAnswer(stats, lang), studentChips(lang, input.targetRole ?? null), input.targetRole ?? null);
    }
  }

  // ---------------- Étudiant : offres réelles (recherche, comparaison, écart) ----------------
  if (audience === "student" && deps.searchOffers && isOfferQuestion(message)) {
    const found = await deps.searchOffers(message).catch(() => null);
    if (found) {
      await run("market", async () => found, (r) => `${r.total} offre(s)`);
      const role = detectRole(message) ?? input.targetRole ?? null;
      return finish("offer_search", offerSearchAnswer(found, lang), studentChips(lang, role), role, role !== (input.targetRole ?? null));
    }
  }

  // ---------------- RAG + Groq (facultatif, repli local automatique) ----------------
  // Si le classifieur vient de constater qu'aucun fournisseur n'est utilisable, inutile de charger le contexte RAG (coûteux) pour rien.
  if (deps.generate && !llmDown) {
    const words = n.split(" ").filter(Boolean).length;
    const picked = audience === "student" && !CHANGE_ROLE.test(n) ? detectRole(message) : null;
    const trivial = (greeting && words <= 3) || ((SMALLTALK.test(n) || THANKS.test(n) || BYE.test(n)) && words <= 6) || CHANGE_ROLE.test(n)
      || (picked !== null && words <= 4) || (audience === "student" && expectingRole && words <= 4);
    if (!trivial) {
      const ragRole = audience === "student" ? (picked ?? input.targetRole ?? null) : null;
      const gs = now();
      const out = await deps.generate({ message, history: input.history, lang, targetRole: ragRole, audience, pathname: input.pathname ?? null })
        .catch((e): RagFailure => ({ failure: { ms: Math.round(now() - gs), reason: `erreur inattendue : ${(e as Error)?.message ?? "inconnue"}` } }));
      if (out && "failure" in out) {
        // Temps perdu et raison exacte du repli, au lieu d'un silence : visible dans la trace et dans les journaux serveur.
        trace.push({ id: "groq", label: en ? "LLM cascade · failed" : "Cascade LLM · échec", ms: out.failure.ms, ok: false, detail: out.failure.reason });
        llmFailure = out.failure.reason;
      } else if (out) {
        const seen = new Set<ToolId>();
        for (const s of out.trace) {
          const id = RAG_TOOL[s.source];
          if (seen.has(id)) continue;
          seen.add(id);
          trace.push({ id, label: TOOL_LABELS[id], ms: s.ms, ok: s.ok });
        }
        const engine = out.engine ?? "groq";
        trace.push({ id: "groq", label: `${PROVIDERS[engine].label} RAG`, ms: out.ms, ok: true, detail: engine });
        sortTrace(trace);
        const suggestions = audience === "student" ? studentChips(lang, ragRole) : audience === "company" ? companyChips(lang) : guestChips(lang);
        return {
          lang, targetRole: ragRole, roleChanged: audience === "student" && ragRole !== (input.targetRole ?? null), kind: "rag",
          answer: out.answer, suggestions, tools: trace, totalMs: Math.round(now() - t0), engine, profileFill, offerFill, routing, fallbackReason: null,
        };
      }
    }
  }

  // ---------------- Étudiant ----------------
  if (audience === "student" && deps.makeTools) {
    const found = CHANGE_ROLE.test(n) ? null : detectRole(message);
    const targetRole = CHANGE_ROLE.test(n) ? null : found ?? input.targetRole ?? null;
    const roleChanged = Boolean(found && found !== input.targetRole) || (CHANGE_ROLE.test(n) && input.targetRole !== null);
    // Une question pratique (« comment améliorer mon profil ») relève de la base de connaissances, pas du simple résumé de profil.
    const kEarly = matchKnowledge(message, audience);
    const intents = explicitIntents(message).filter((i) => !(i === "profile" && kEarly));

    if (CHANGE_ROLE.test(n)) {
      return finish("role_reset", plain(en ? "Let's pick a new position" : "Choisissons un nouveau poste", askRole(lang)), roleChips(lang), null, roleChanged);
    }
    if (intents.length) {
      const tools = deps.makeTools(targetRole);
      const { answer } = await executePlan(intents, tools, { simHref: deps.simHref, lang, run });
      const scoped = targetRole ? { ...answer, title: `${answer.title} · ${roleLabel(targetRole, lang)}` } : answer;
      return finish("analysis", { ...scoped, summary: `${greeting ? hello : ""}${scoped.summary}` }, studentChips(lang, targetRole), targetRole, roleChanged);
    }
    const focus = CERT_Q.test(n) ? "certs" : PROJECT_Q.test(n) ? "projects" : SKILL_Q.test(n) ? "skills" : "all";
    if (found || (targetRole && focus !== "all")) {
      const ans = await roleAnswer(targetRole!, deps.makeTools(targetRole), lang, focus, run, deps.simHref);
      const intro = roleChanged ? (en ? `Got it, target position: ${roleLabel(targetRole!, "en")}. ` : `C'est noté, poste visé : ${roleLabel(targetRole!, "fr")}. `) : "";
      return finish("role", { ...ans, summary: `${greeting ? hello : ""}${intro}${ans.summary}` }, studentChips(lang, targetRole), targetRole, roleChanged);
    }
    if (focus !== "all" && !targetRole) {
      const k = matchKnowledge(message, audience);
      const t = k ? knowledgeText(k, lang) : null;
      await run("knowledge", async () => k?.id ?? "aucune", (r) => r);
      return finish("ask_role", plain(t?.title ?? (en ? "Let's target your position" : "Ciblons ton poste"), `${t ? "" : en ? "To recommend the right certifications and projects, I need your target position. " : "Pour te recommander les bonnes certifications et les bons projets, j'ai besoin de ton poste visé. "}${askRole(lang)}`, t ? [{ heading: t.title, bullets: t.bullets }] : []), roleChips(lang), null);
    }
  }

  // ---------------- Recruteur ----------------
  if (audience === "company" && deps.companyTools) {
    const ct = deps.companyTools;
    if (COMPANY_STATUS.test(n) || (COMPANY_IMPROVE.test(n) && /(offre|offer|annonce|posting|critere|criteria)/.test(n))) {
      const offers = await run("company", () => ct.getMyOffersTool(), (r) => `${r.length} offre(s)`);
      if (!offers?.length) return finish("company_empty", plain(en ? "No offer yet" : "Aucune offre pour l'instant", en ? "You have not created any offer yet. Start with “+ New offer”: paste your job description into Smart fill to pre-fill the 5 steps." : "Vous n'avez pas encore d'offre. Commencez par « + Nouvelle offre » : collez votre fiche de poste dans « Remplissage intelligent » pour pré-remplir les 5 étapes.", [], [{ label: en ? "Create an offer" : "Créer une offre", href: "/company/offers/new" }]), companyChips(lang), null);
      const target = offers.find((o) => o.status === "published") ?? offers[0];
      const health = COMPANY_IMPROVE.test(n) ? await run("trends", () => ct.getOfferHealthTool(target.id), (r) => `${r.sample} candidature(s)`) : null;
      const statusFr: Record<string, string> = { draft: "brouillon", published: "publiée", closed: "clôturée" };
      const sections: AgentSection[] = [{
        heading: en ? "Your offers" : "Vos offres",
        bullets: offers.slice(0, 6).map((o) => en
          ? `${o.title} (${o.status}, ${offerTimeLabel(o.deadline, "en")}): ${o.applicants} application(s), ${o.accepted} admitted${o.avgScore !== null ? `, average score ${f1(o.avgScore, lang)}, best ${f1(o.topScore!, lang)}` : ""}${o.avgTrust !== null ? `, average proof ${Math.round(o.avgTrust)}%` : ""}.`
          : `${o.title} (${statusFr[o.status] ?? o.status}, ${offerTimeLabel(o.deadline, "fr")}) : ${o.applicants} candidature(s), ${o.accepted} admis${o.avgScore !== null ? `, score moyen ${f1(o.avgScore, lang)}, meilleur ${f1(o.topScore!, lang)}` : ""}${o.avgTrust !== null ? `, preuve moyenne ${Math.round(o.avgTrust)} %` : ""}.`),
      }];
      if (health) {
        sections.push({
          heading: en ? `How to improve “${health.title}”` : `Améliorer « ${health.title} »`,
          bullets: [
            ...(health.alignment !== null ? [en ? `Alignment with market trends: ${health.alignment}%.` : `Alignement sur les tendances du marché : ${health.alignment} %.`] : []),
            ...health.missingRising.map((m) => en ? `Rising but absent from your criteria: ${m.label} — ${m.explanationEn}` : `En hausse mais absent de vos critères : ${m.label} — ${m.status}. ${m.explanation}`),
            ...health.declining.map((d) => en ? `Declining on the market: ${d}.` : `En baisse sur le marché : ${d}.`),
            ...health.insights,
            ...(health.sample < 5 ? [en ? "Criteria suggestions appear from 5 applications." : "Les suggestions sur vos critères apparaissent à partir de 5 candidatures."] : []),
          ],
        });
      }
      const total = offers.reduce((s, o) => s + o.applicants, 0);
      const summary = en
        ? `You have ${offers.length} offer(s) and ${total} application(s) in total. ${health ? `Focus: “${health.title}”${health.missingRising[0] ? `, consider adding ${health.missingRising[0].label}` : ""}.` : "Ask me how to improve an offer for targeted advice."}`
        : `Vous avez ${offers.length} offre(s) et ${total} candidature(s) au total. ${health ? `Focus : « ${health.title} »${health.missingRising[0] ? `, pensez à ajouter ${health.missingRising[0].label}` : ""}.` : "Demandez-moi comment améliorer une offre pour des conseils ciblés."}`;
      return finish("company_status", plain(en ? "Your recruitment at a glance" : "Votre recrutement en un coup d'œil", summary, sections, [
        { label: en ? "Open the ranking" : "Ouvrir le classement", href: `/company/offers/${target.id}/candidates` },
        { label: en ? "See insights" : "Voir les suggestions", href: `/company/offers/${target.id}/insights` },
      ]), companyChips(lang), null);
    }
  }

  // ---------------- Commun : guide de page, connaissances, conversation ----------------
  const chips = audience === "student" ? studentChips(lang, input.targetRole) : audience === "company" ? companyChips(lang) : guestChips(lang);
  if (PAGE_HELP.test(n)) {
    const g = pageGuide(input.pathname, lang);
    if (g) return finish("guide", plain(en ? `On this page: ${g.title}` : `Sur cette page : ${g.title}`, g.steps[0], [{ heading: en ? "What to do here" : "Que faire ici", bullets: g.steps }]), chips, input.targetRole);
  }
  const k = matchKnowledge(message, audience);
  if (k && !(greeting && n.split(" ").length <= 2)) {
    const t = knowledgeText(k, lang);
    await run("knowledge", async () => k.id, (r) => r);
    const next = audience === "student" && !input.targetRole ? ` ${askRole(lang)}` : "";
    return finish("knowledge", plain(t.title, `${greeting ? hello : ""}${t.bullets[0]}${next}`, [{ heading: t.title, bullets: t.bullets }], k.href ? [{ label: en ? "Go there" : "Y aller", href: k.href }] : []), audience === "student" && !input.targetRole ? roleChips(lang) : chips, input.targetRole);
  }
  if (IDENTITY.test(n)) {
    const bullets = audience === "company" ? (en
      ? ["Overview of your offers: applications, admitted candidates, scores and proof index.", "Advice to improve an offer, based on market trends and your applications.", "How-to answers: weights, strategy, ranking, selection and emails, fairness, interviews."]
      : ["Bilan de vos offres : candidatures, admis, scores et indice de preuve.", "Conseils pour améliorer une offre, d'après les tendances du marché et vos candidatures.", "Réponses pratiques : pondérations, stratégie, classement, sélection et emails, équité, entretiens."]) : (en
      ? ["Targeted recommendations for your PFE position: key skills, certifications, project ideas.", "Market trends: what companies ask for more and more.", "Your best levers, weak spots and a 30-day plan, simulated with the real scoring engine.", "Career advice: CV, GitHub, interviews, learning resources, and a guide to every page."]
      : ["Recommandations ciblées pour ton poste PFE : compétences clés, certifications, idées de projets.", "Tendances du marché : ce que les entreprises demandent de plus en plus.", "Tes meilleurs leviers, tes points faibles et un plan sur 30 jours, simulés avec le vrai moteur de score.", "Conseils carrière : CV, GitHub, entretiens, ressources pour apprendre, et un guide de chaque page."]);
    return finish("identity", plain(audience === "company" ? (en ? "I'm the HR Assistant" : "Je suis l'Assistant RH") : en ? "I'm Coach PFE" : "Je suis Coach PFE", audience === "company"
      ? (en ? "I fill and edit your offer form (title, city, tools, weights, steps) and review it; you check and save. Figures come from the platform's tools." : "Je remplis et modifie votre formulaire d'offre (intitulé, ville, outils, pondérations, étapes) et je le relis ; vous vérifiez et enregistrez. Les chiffres viennent des outils de la plateforme.")
      : en ? "I'm your free PFE assistant: every figure I give is computed by the platform's tools, from your own data. I can pre-fill your profile; you confirm before anything is saved." : "Je suis ton assistant PFE gratuit : chaque chiffre que je donne est calculé par les outils de la plateforme, à partir de tes propres données. Je peux pré-remplir ton profil ; tu confirmes avant tout enregistrement.", [{ heading: en ? "What I can do" : "Ce que je sais faire", bullets }]), chips, input.targetRole);
  }
  if (SMALLTALK.test(n)) {
    const s = audience === "student"
      ? (en ? `I'm doing great, thanks for asking! How about you? ${input.targetRole ? `Shall we keep working on ${roleLabel(input.targetRole, "en")}?` : askRole(lang)}` : `Ça va très bien, merci de demander ! Et toi ? ${input.targetRole ? `On continue sur ${roleLabel(input.targetRole, "fr")} ?` : askRole(lang)}`)
      : (en ? "I'm doing great, thanks! How can I help with your recruitment today?" : "Ça va très bien, merci ! Comment puis-je vous aider dans votre recrutement aujourd'hui ?");
    return finish("smalltalk", plain(en ? "Doing great!" : "Ça va bien !", s), chips, input.targetRole);
  }
  if (greeting) {
    const s = audience === "student"
      ? (input.targetRole
        ? (en ? `Hi! Good to see you again. Shall we continue with ${roleLabel(input.targetRole, "en")}, or would you like another position?` : `Bonjour ! Content de te revoir. On continue avec ${roleLabel(input.targetRole, "fr")}, ou tu préfères un autre poste ?`)
        : (en ? "Hi! How are you doing? Which PFE position or tech domain would you like recommendations for today (e.g., Full-Stack, Data/AI, DevOps, Cybersecurity)?" : "Bonjour ! Comment ça va ? Pour quel poste ou domaine PFE souhaites-tu des recommandations aujourd'hui ?"))
      : audience === "company"
        ? (en ? "Hello! How can I help with your recruitment today? I can review your offers, suggest improvements or explain any feature." : "Bonjour ! Comment puis-je vous aider dans votre recrutement aujourd'hui ? Je peux faire le bilan de vos offres, proposer des améliorations ou expliquer une fonctionnalité.")
        : (en ? "Hello! I'm the PFE-MATCH assistant. Ask me how the platform works, or sign in to get personalised recommendations." : "Bonjour ! Je suis l'assistant PFE-MATCH. Demandez-moi comment fonctionne la plateforme, ou connectez-vous pour des recommandations personnalisées.");
    return finish("greeting", plain(en ? "Hello!" : "Bonjour !", s), chips, input.targetRole);
  }
  if (THANKS.test(n)) return finish("thanks", plain(en ? "You're welcome!" : "Avec plaisir !", en ? "You're welcome! Anything else I can help with?" : "Avec plaisir ! Je peux t'aider sur autre chose ?"), chips, input.targetRole);
  if (BYE.test(n)) return finish("bye", plain(en ? "See you soon!" : "À bientôt !", en ? "See you soon, and good luck with your PFE!" : "À bientôt, et bonne chance pour ton PFE !"), chips, input.targetRole);
  if (audience === "student" && expectingRole) {
    return finish("role_unknown", plain(en ? "Which position?" : "Quel poste ?", en ? "I didn't recognise that position. Pick one of these, or describe it with a few keywords (e.g. “data engineer”, “DevOps”, “mobile Flutter”)." : "Je n'ai pas reconnu ce poste. Choisis-en un ci-dessous, ou décris-le en quelques mots-clés (ex. « data engineer », « DevOps », « mobile Flutter »)."), roleChips(lang), input.targetRole);
  }
  const g = pageGuide(input.pathname, lang);
  return finish("fallback", plain(en ? "Let me help" : "Je vous aide", en
    ? `I'm not sure I understood. ${audience === "student" ? "I can recommend certifications and projects for a PFE position, analyse market trends, find your best lever or build a 30-day plan." : "I can explain any feature and guide you on this page."}`
    : `Je ne suis pas sûr d'avoir compris. ${audience === "student" ? "Je peux te recommander des certifications et des projets pour un poste PFE, analyser les tendances du marché, trouver ton meilleur levier ou construire un plan sur 30 jours." : "Je peux expliquer chaque fonctionnalité et vous guider sur cette page."}`,
  g ? [{ heading: en ? `On this page: ${g.title}` : `Sur cette page : ${g.title}`, bullets: g.steps }] : []), chips, input.targetRole);
}
