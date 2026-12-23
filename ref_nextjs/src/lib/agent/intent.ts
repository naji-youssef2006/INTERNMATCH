/**
 * Routage sémantique d'un tour étudiant : que veut VRAIMENT l'utilisateur ?
 * - Classifieur LLM structuré (callTool + zod, température 0, timeout court, budget global borné) qui lit le message,
 *   les derniers tours, la session projet active et le poste visé.
 * - Repli déterministe encadré (hors ligne, quota, erreur) : normalisation (« git hub » → « github »), priorité au projet
 *   dès qu'un dépôt ou un nom de projet est évoqué, et distinction stricte projet existant (singulier) / nouveaux projets
 *   PFE à recommander (pluriel, marché).
 * - Session « collante » : tant qu'un projet est actif, les questions de suivi restent sur le projet ; seule une rupture
 *   explicite (offres, scores, certifications, simulation « Et si... », nouveau dépôt) en sort.
 * Pur et sans accès base : toute l'inspection et la résolution de dépôt restent dans project-inspector / mentor.
 */
import { z } from "zod";
import { INTENT_CLASSIFIER_PROMPT, INTENT_IDS, LLM_BUDGET, type IntentId, type ProviderId } from "@/config/ai";
import { callTool, describeAttempts, llmStatus, type LlmDeps, type ProviderAttempt } from "../ai/llm";
import { normalizeKey } from "../import/normalize";
import { roleLabel } from "../roles";
import type { RoleId } from "../roles-catalog";
import {
  detectPasted, detectProjectTurn, inProjectInterview, nameMatchesRepo, parseRepoRef, repoName, wantsCodeDetail as detectCodeDetail,
  type ProjectHint, type ProjectSession, type ProjectTurn,
} from "./project-inspector";

export type { IntentId };
export const INTENTS = INTENT_IDS;

/* ------------------------------ Schéma de sortie ------------------------------ */

/** « » ou null => null (les schémas d'outils des fournisseurs n'acceptent pas null). */
const optionalText = (max: number) => z.string().nullish().transform((v) => { const t = (v ?? "").trim().slice(0, max); return t ? t : null; });
export const intentSchema = z.object({
  intent: z.enum(INTENT_IDS),
  targetRepoOrProjectName: optionalText(200),
  focusTopic: optionalText(80),
  wantsCodeDetail: z.boolean(),
  confidence: z.number().min(0).max(1),
  shortReasoning: z.string().trim().max(400),
});
export type IntentResult = z.infer<typeof intentSchema>;

export type IntentQuery = {
  message: string;
  history: { role: "user" | "assistant"; content: string }[];
  hasActiveProject: boolean;
  /** owner/repo du projet actif (null sans session). */
  activeRepo: string | null;
  targetRole: RoleId | null;
};
export type IntentOutcome = {
  result: IntentResult;
  source: "llm" | "local";
  provider?: ProviderId; model?: string;
  ms: number;
  /** Pourquoi le routeur local a été utilisé (clé absente, quota, 404, délai...) ; null si le LLM a répondu ou n'a pas été tenté. */
  fallbackReason: string | null;
  /** Le LLM a été tenté et plus aucun fournisseur n'est utilisable : inutile de relancer une génération coûteuse. */
  llmDown: boolean;
  attempts: ProviderAttempt[];
};

const TOOL_PARAMETERS = {
  type: "object" as const,
  properties: {
    intent: { type: "string" as const, enum: [...INTENT_IDS], description: "Intention réelle de l'utilisateur." },
    targetRepoOrProjectName: { type: "string" as const, description: "Nom de projet, owner/repo ou URL GitHub cités ; chaîne vide si aucun." },
    focusTopic: { type: "string" as const, description: "Sujet précis demandé (objectif, technologies, RAG, cascade LLM, authentification...) ; chaîne vide si aucun." },
    wantsCodeDetail: { type: "boolean" as const, description: "Vrai uniquement si l'utilisateur demande explicitement le code, des fonctions ou des noms de fichiers." },
    confidence: { type: "number" as const, description: "Confiance de 0 à 1." },
    shortReasoning: { type: "string" as const, description: "Une phrase interne pour les journaux." },
  },
  required: ["intent", "targetRepoOrProjectName", "focusTopic", "wantsCodeDetail", "confidence", "shortReasoning"],
};
const INTENT_TOOL = { name: "classify_intent", description: "Classe l'intention réelle du message de l'étudiant.", parameters: TOOL_PARAMETERS, schema: intentSchema };

/* ------------------------------ Normalisation ------------------------------ */

/** « git hub », « git-hub », « gitub », « guithub »... => « github ». */
export function fixGithubTypos(text: string): string {
  return text.replace(/\b(?:git[\s._-]+hub|gue?ithub|gethub|gitub|githb|gihub|gtihub)\b/gi, "github");
}
/** Clé de comparaison : sans accents ni casse, « git hub » → « github », et « ça marche » (fonctionne) distingué du « marché » (market). */
const plainKey = (text: string) => normalizeKey(fixGithubTypos(text)).replace(/\b(ca|cela|comment|il|elle|ils|tout|ne|n.)\s*marche(nt)?\b/g, "$1 fonctionne");

const GH_SIGNAL = /\bgithub\b|\b(repos?|repositor(?:y|ies)|depots?)\b/;
const PROJECT_SING = /\b(le|ce|cet|cette|mon|ma|son|sa|notre|ton|ta|mes|my|this|the)\s+(projet|project|repo|depot|repository|code|application|appli|app|realisation)\b|\b(objectif|but|architecture|fonctionnement) (du|de ce|de mon|de notre) (projet|repo|depot|code|application)\b|\ba quoi (sert|ca sert).{0,20}\b(projet|repo|application)\b|\btechnologies? (integree?s?|utilisee?s?|du projet|de ce projet|de mon projet)\b|\bstack (du|de ce|de mon) (projet|repo)\b/;
const MARKET_WORDS = /\b(offres?|entreprises?|societes?|marche|tendances?|recrut\w*|statistiques?|stats?|salaires?|market|jobs?|internships?|postes? ouverts?)\b/;
const CERT_WORDS = /\b(certifs?|certifications?|certificats?|competences? a (apprendre|acquerir)|roadmap|feuille de route|plan sur 30 jours|quel poste|quel domaine)\b/;
const SCORE_WORDS = /\b(mon score|mon classement|mon rang|mes candidatures?|points? faibles?|meilleur levier|compatibilite)\b/;
const WHATIF_WORDS = /(\bet si\b|\bwhat if\b|\bsimul\w*\b.{0,25}\b(score|classement|rang|certification)\b|\bsi j.(ajoute|obtiens|passe|fais)\b)/;
const PROFILE_WORDS = /\b(mon profil|my profile|mes competences|resume mon profil|profil verifie|mes preuves|mon cv)\b/;
const INTERVIEW_WORDS = /(entretien|interview|jury|soutenance|questions? (pieges?|techniques?)|pose.?moi des questions|interroge.?moi|quiz me|mock)/;
const ANALYZE_VERBS = /\b(analy[sz]\w*|inspect\w*|examin\w*|explor\w*|audit\w*|scan\w*|regarde\w*|review|rentre\w*|entre\w*|va voir|ouvre\w*|consulte\w*|check)\b/;
const IMPROVE_WORDS = /(ameliore\w*|evolutions?|evoluer|plus d.?idees?|autres? idees?|idees? (d.|de |pour )?(amelioration|evolution|fonctionnalit\w*|suite)|aller plus loin|pistes?|prochaines etapes|que (pourrait|peut).on ajouter|comment l.ameliorer|renforcer|faiblesses?|ameliorations?)/;
const NEW_PROJECT_IDEAS = /\b(idees?|ideas?|propositions?|suggest\w*|propos\w*|recommand\w*|exemples?)\b.{0,30}\bprojets?\b|\bquels? projets? (faire|choisir|realiser|developper)\b|\bprojets? (pfe |github |portfolio )?(pour|en|de) (le |la |l.|un |une )?(cloud|devops|data|ia|ai|cyber\w*|web|mobile|reseau\w*|full.?stack|ml)\b/;
const CONCEPT_Q = /\b(c.?est quoi|cest quoi|c quoi|qu.?est.?ce que|what is|explique(-moi)?|definis|difference entre)\b/;
const NAME_STOP = new Set(["de", "du", "des", "le", "la", "les", "un", "une", "mon", "ma", "mes", "ce", "cet", "cette", "ces", "pfe", "github", "que", "qui", "quoi", "pour", "avec", "sur", "dans", "sans", "et", "ou", "est", "existant", "actif", "principal", "final", "complet", "meme", "suivant", "en", "au", "aux", "son", "sa", "ses", "ton", "ta", "tes", "notre", "nos", "votre", "git", "hub", "code", "idee", "idees", "technologie", "technologies", "objectif", "but", "plus", "tres", "bien", "cela", "ca", "il", "elle", "the", "this", "my", "your", "of", "and", "for", "with"]);
const NAME_RE = /\b(?:projet|project|repo|repository|depot|application|appli)\s+(?:(?:nomme|appele|intitule|called|named)\s+)?(?:["'«“]\s*)?([A-Za-z0-9][\w.-]{2,60})/gi;

/** Nom de projet cité sans URL (« projet ressurect »), seulement quand le contexte l'autorise (GitHub, verbe d'analyse, nom typé). */
export function projectNameIn(message: string): string | null {
  const text = fixGithubTypos(message).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const n = text.toLowerCase();
  const context = GH_SIGNAL.test(n) || ANALYZE_VERBS.test(n);
  for (const m of text.matchAll(NAME_RE)) {
    const name = m[1].replace(/[.-]+$/, "");
    if (name.length < 3 || /^\d+$/.test(name) || NAME_STOP.has(name.toLowerCase())) continue;
    const typed = /[0-9_.-]/.test(name) || /[A-Z]/.test(name);
    if (context || typed) return name;
  }
  return null;
}
/** Le message évoque-t-il « un projet » (GitHub, dépôt, projet au singulier, nom cité) ? Sert à ne jamais fuir vers les recommandations. */
export function mentionsProject(message: string): boolean {
  const n = plainKey(message);
  return GH_SIGNAL.test(n) || PROJECT_SING.test(n) || projectNameIn(message) !== null;
}

const FOCUS: [RegExp, string][] = [
  [/\b(objectif|but|a quoi (ca )?sert|purpose)\b/, "objectif"],
  [/\b(technolog\w*|stack|outils?|bibliotheques?|librairies?|frameworks?)\b/, "technologies"],
  [/\bcascade\b|\bfournisseurs? (de )?llm\b|\bllm\b/, "cascade LLM"],
  [/\brag\b|\bretrieval\b|\bembeddings?\b/, "RAG"],
  [/\b(auth\w*|login|connexion|roles?)\b/, "authentification"],
  [/\b(base de donnees|rls|supabase|postgres\w*|sql)\b/, "base de données"],
  [/\b(tests?|vitest|jest|qualite)\b/, "tests"],
  [/\b(docker\w*|deploi\w*|ci\/cd|production)\b/, "déploiement"],
  [/\b(limites?|faiblesses?)\b/, "limites"],
  [/\barchitecture\b/, "architecture"],
  [/\b(tokens?|quotas?)\b/, "tokens et quotas"],
];
const focusOf = (n: string): string | null => FOCUS.find(([re]) => re.test(n))?.[1] ?? null;

/* ------------------------------ Routeur local (repli déterministe) ------------------------------ */

const local = (intent: IntentId, q: IntentQuery, confidence: number, why: string, target: string | null = null): IntentResult => ({
  intent, targetRepoOrProjectName: target, focusTopic: focusOf(plainKey(q.message)), wantsCodeDetail: detectCodeDetail(fixGithubTypos(q.message)), confidence, shortReasoning: `règle locale : ${why}`,
});

/**
 * Routeur local, strictement encadré. Priorité : simulation « Et si » > entretien > dépôt / projet nommé > marché, offres, certifications >
 * nouveaux projets (pluriel) > amélioration > projet existant (singulier ou session) > profil > concept > indécis.
 */
export function localIntent(q: IntentQuery): IntentResult {
  const fixed = fixGithubTypos(q.message);
  const n = plainKey(q.message);
  const ref = parseRepoRef(fixed);
  const name = ref ? repoName(ref) : projectNameIn(q.message);
  const gh = GH_SIGNAL.test(n);
  const singular = PROJECT_SING.test(n);
  const active = q.hasActiveProject;
  const newTarget = Boolean(name) && !(q.activeRepo && nameMatchesRepo(name!, q.activeRepo));
  const projectish = gh || singular || Boolean(name);
  const market = MARKET_WORDS.test(n);

  if (WHATIF_WORDS.test(n)) return local("whatif_simulation", q, 0.7, "formulation « Et si... »");
  if (INTERVIEW_WORDS.test(n) && (active || projectish || !market)) return local("project_interview", q, 0.65, "demande d'entretien", name);
  if (ref || newTarget || (gh && !active)) {
    const intent: IntentId = ANALYZE_VERBS.test(n) || (gh && !singular) || !name ? "inspect_repo" : "explain_project";
    return local(intent, q, 0.75, "dépôt ou nom de projet évoqué : priorité à l'inspection, jamais au profil", name);
  }
  if (market && !singular && !(active && IMPROVE_WORDS.test(n))) return local("market_search", q, 0.6, "offres / marché");
  if (CERT_WORDS.test(n) && !singular) return local("career_recommendations", q, 0.6, "certifications / compétences / feuille de route");
  if (SCORE_WORDS.test(n) && !singular) return local("profile_summary", q, 0.55, "score / candidatures");
  if (NEW_PROJECT_IDEAS.test(n) && !singular && !gh) return local("career_recommendations", q, 0.65, "idées de NOUVEAUX projets (pluriel / domaine)");
  if (IMPROVE_WORDS.test(n) && (active || singular || gh)) return local("project_improvements", q, 0.65, "amélioration du projet existant");
  if (active || singular) return local("explain_project", q, active ? 0.6 : 0.65, active ? "session projet active : suivi sur le projet" : "projet existant au singulier");
  if (PROFILE_WORDS.test(n)) return local("profile_summary", q, 0.6, "profil PFE-MATCH");
  if (CONCEPT_Q.test(n)) return local("general_tech_concept", q, 0.4, "question de concept");
  return local("clarify", q, 0.2, "aucun signal exploitable");
}

/* ------------------------------ Classifieur LLM ------------------------------ */

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
export function intentPrompt(q: IntentQuery): string {
  const turns = q.history.slice(-4).map((m) => `- ${m.role === "user" ? "étudiant" : "assistant"} : ${clip(m.content.replace(/\s+/g, " "), 280)}`);
  return [
    `MESSAGE : ${clip(q.message, 1200)}`,
    "DERNIERS TOURS :", ...(turns.length ? turns : ["- (aucun)"]),
    `PROJET_ACTIF : ${q.hasActiveProject ? `oui (${q.activeRepo ?? "code collé"})` : "non"}`,
    `POSTE_VISÉ : ${q.targetRole ? roleLabel(q.targetRole, "fr") : "aucun"}`,
  ].join("\n");
}

const CODE_WORDS = /\b(code|fichiers?|files?|fonctions?|functions?|source|snippets?|chemins?|path|script|classe)\b/;
/** wantsCodeDetail n'est vrai que si la demande est explicite : détecteur déterministe, ou LLM ET vocabulaire de code présent. */
export const resolveCodeDetail = (llm: boolean, message: string): boolean => detectCodeDetail(fixGithubTypos(message)) || (llm && CODE_WORDS.test(plainKey(message)));

/**
 * Classe l'intention. Ne lève jamais : sans clé, hors ligne, quota ou délai, le routeur local prend le relais et la raison
 * exacte est renvoyée (`fallbackReason`). Budget borné : timeout court par tentative et plafond global.
 */
export async function classifyIntent(q: IntentQuery, deps: LlmDeps = {}): Promise<IntentOutcome> {
  const clock = deps.now ?? Date.now;
  const t0 = clock();
  const env = deps.env ?? process.env;
  const fallback = (reason: string, attempts: ProviderAttempt[], llmDown: boolean): IntentOutcome => ({
    result: localIntent(q), source: "local", ms: Math.round(clock() - t0), fallbackReason: reason, llmDown, attempts,
  });
  if (env.AI_EXTRACTION?.trim().toLowerCase() === "off") return { ...fallback("", [], false), fallbackReason: null };
  const status = llmStatus(env, clock());
  if (!status.available) return fallback(status.reason ?? "aucun fournisseur LLM utilisable", [], true);
  const sink: ProviderAttempt[] = [];
  const r = await callTool(INTENT_TOOL, INTENT_CLASSIFIER_PROMPT, intentPrompt(q), {
    ...deps, env, timeoutMs: deps.timeoutMs ?? LLM_BUDGET.classifierTimeoutMs, deadlineMs: deps.deadlineMs ?? LLM_BUDGET.classifierDeadlineMs, skipPaused: true, attemptsSink: sink,
  }).catch(() => null);
  if (!r) {
    const reason = describeAttempts(sink) || "aucun fournisseur disponible";
    console.warn(`[assistant] classifieur d'intention : repli sur le routeur local (${reason})`);
    return fallback(reason, sink, !llmStatus(env, clock()).available);
  }
  const args = r.args;
  let result: IntentResult = { ...args, wantsCodeDetail: resolveCodeDetail(args.wantsCodeDetail, q.message) };
  // Confiance faible : le routeur local tranche s'il est plus sûr.
  if (result.confidence < 0.35) {
    const l = localIntent(q);
    if (l.confidence > result.confidence && l.confidence >= 0.5) result = { ...l, shortReasoning: `LLM peu sûr (${result.confidence}) → ${l.shortReasoning}` };
  }
  return { result, source: "llm", provider: r.provider, model: r.model, ms: Math.round(clock() - t0), fallbackReason: null, llmDown: false, attempts: r.attempts.length ? r.attempts : sink };
}

/* ------------------------------ Décision de routage ------------------------------ */

export type Route =
  /** Tour sur le projet (inspection, explication, améliorations, entretien) : jamais de RAG plateforme. */
  | { kind: "project"; turn: ProjectTurn }
  /** Question sur « son » projet sans session ni dépôt résolu : on demande le lien ou le nom, jamais de fiche de recommandations. */
  | { kind: "ask_project" }
  /** Flux historique (mentor, marché, offres, RAG plateforme, recommandations par poste). */
  | { kind: "legacy" };
export type RouteDecision = { route: Route; outcome: IntentOutcome | null; reason: string; /** Intention effective après garde-fous (peut différer de celle du classifieur). */ result?: IntentResult };

const BREAKS = new Set<IntentId>(["market_search", "career_recommendations", "profile_summary", "whatif_simulation"]);
const PROJECT_INTENTS = new Set<IntentId>(["inspect_repo", "explain_project", "project_improvements", "project_interview"]);

/**
 * Décide du flux d'un tour étudiant. `skip` : message trivial (salutation, merci...) : aucun appel LLM, flux historique.
 * `classify` : classifieur injectable (LLM + repli local) ; défaut : routeur local.
 */
export async function routeStudentTurn(
  input: { message: string; history: { role: "user" | "assistant"; content: string }[]; session: ProjectSession | null; targetRole: RoleId | null },
  o: { skip?: boolean; classify?: (q: IntentQuery) => Promise<IntentOutcome> } = {},
): Promise<RouteDecision> {
  const { message, history, session } = input;
  const fixed = fixGithubTypos(message);
  const codeDetail = detectCodeDetail(fixed);
  const hint = (intent: string, focus: string | null, code = codeDetail): ProjectHint => ({ intent, focusTopic: focus, wantsCodeDetail: code });

  // 1) Signaux forts, sans LLM : entretien en cours, URL / owner/repo, code ou arborescence collés.
  const ref = parseRepoRef(fixed);
  const pasted = ref ? null : detectPasted(message);
  const answering = inProjectInterview(history, session);
  if (answering || ref || pasted) {
    const turn = detectProjectTurn(fixed, history, session);
    if (turn) return { route: { kind: "project", turn: { ...turn, hint: hint(`rule_${turn.mode}`, null) } }, outcome: null, reason: answering ? "entretien projet en cours" : ref ? "dépôt cité" : "contenu collé" };
    return { route: { kind: "legacy" }, outcome: null, reason: "signal fort sans tour projet (stop, code isolé)" };
  }
  if (o.skip) return { route: { kind: "legacy" }, outcome: null, reason: "message trivial" };

  // 2) Classification (LLM puis repli local) et garde-fous.
  const q: IntentQuery = { message, history: history.slice(-4), hasActiveProject: Boolean(session), activeRepo: session && session.source === "github" ? session.repo : null, targetRole: input.targetRole };
  const outcome = o.classify ? await o.classify(q) : { result: localIntent(q), source: "local" as const, ms: 0, fallbackReason: null, llmDown: false, attempts: [] };
  let r = outcome.result;
  const loc = outcome.source === "local" ? r : localIntent(q);

  // Garde-fou : un message qui évoque GitHub / un dépôt / un projet nommé n'est jamais un résumé de profil ni une recommandation.
  const projecty = mentionsProject(message) && !MARKET_WORDS.test(plainKey(message)) && !WHATIF_WORDS.test(plainKey(message));
  if (!PROJECT_INTENTS.has(r.intent) && r.intent !== "general_tech_concept" && projecty && PROJECT_INTENTS.has(loc.intent) && !(NEW_PROJECT_IDEAS.test(plainKey(message)) && !PROJECT_SING.test(plainKey(message)))) {
    r = { ...loc, shortReasoning: `garde-fou : ${loc.shortReasoning} (LLM : ${r.intent})` };
  }
  // Session collante : seule une rupture explicite en sort (LLM sûr, ou rupture lexicale locale).
  const stickyBreak = Boolean(session) && BREAKS.has(r.intent) && (outcome.source === "llm" ? r.confidence >= 0.6 || BREAKS.has(loc.intent) : true);
  const name = r.targetRepoOrProjectName;
  const sameAsSession = Boolean(name && session && (nameMatchesRepo(name, session.repo) || (parseRepoRef(fixGithubTypos(name)) && repoName(parseRepoRef(fixGithubTypos(name))!).toLowerCase() === session.repo.toLowerCase())));
  const nameRef = name ? parseRepoRef(fixGithubTypos(name)) : null;
  const newTarget = Boolean(name) && !sameAsSession;
  const h = hint(r.intent, r.focusTopic, r.wantsCodeDetail);
  const project = (mode: ProjectTurn["mode"]): RouteDecision => ({
    route: { kind: "project", turn: { mode, ref: newTarget ? nameRef : null, pasted: null, answering: false, name: newTarget && !nameRef ? name : null, hint: h } },
    outcome, reason: r.shortReasoning, result: r,
  });
  const ask: RouteDecision = { route: { kind: "ask_project" }, outcome, reason: r.shortReasoning, result: r };
  const legacy: RouteDecision = { route: { kind: "legacy" }, outcome, reason: r.shortReasoning, result: r };

  if (session && !stickyBreak) {
    // Un autre dépôt cité : on l'inspecte ; sinon tout reste sur le projet actif.
    if (r.intent === "project_interview") return project("interview");
    if (r.intent === "inspect_repo" && newTarget) return project("analyze");
    return project("explain");
  }
  switch (r.intent) {
    case "inspect_repo": return project("analyze");
    case "project_interview": return session || name || mentionsProject(message) ? project("interview") : legacy;
    case "explain_project":
    case "project_improvements": return name ? project("explain") : ask;
    case "general_tech_concept": return legacy;
    case "clarify": return mentionsProject(message) ? ask : legacy;
    default: return legacy;
  }
}
