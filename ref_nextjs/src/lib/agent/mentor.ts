/**
 * Mentor GitHub, Architecte Technique et Coach d'entretien (étudiant).
 * - Idées de projets, architecture et code : LLM (Groq / Gemini avec repli) en mode texte long, sinon gabarits riches.
 * - Simulation d'entretien : questions par pilier, évaluation de la réponse, question suivante.
 * Frontière stricte : les faits de la plateforme (offres, entreprises, chiffres) viennent UNIQUEMENT de
 * PLATFORM_FACTS (marketStats / searchOffers) ; toute ligne chiffrée sur les offres absente des faits est retirée.
 */
import { INTERVIEW_PROMPT, LLM_BUDGET, MENTOR_MAX_TOKENS, MENTOR_PROMPT, MENTOR_TEMPERATURE, MENTOR_TIMEOUT_MS, PROJECT_COACH_DETAIL_PROMPT, PROJECT_COACH_PROMPT, PROJECT_INTERVIEW_PROMPT, extractionEnabled, type ProviderId } from "@/config/ai";
import {
  OBSERVED_EN, OBSERVED_FR, PASTED_REPO, citedPaths, describeInspectorError, inspectPasted, inspectRepo, isKnownPath, lastInterviewQuestion, loadMoreFiles, nameMatchesRepo, repoFromUrls, repoName, resolveRepoByName, questionWithoutPaths, stripCodeAndPaths, stripPathParens, tokensOf, topicsOf, truncateText, redactSecrets, usernameFromText, wantsCodeDetail,
  type FileExcerpt, type InspectOutcome, type Pasted, type ProjectHint, type ProjectMode, type ProjectSession, type RepoRef,
} from "./project-inspector";
import { normalizeKey } from "../import/normalize";
import { callText, describeAttempts, llmStatus, type ChatTurn, type LlmDeps, type ProviderAttempt } from "../ai/llm";
import type { SkillEntry } from "../prefill/match";
import type { RecommendedOffer } from "../recommendations";
import { roleDef } from "../roles";
import type { RoleId } from "../roles-catalog";
import type { Lang } from "./lang";
import { isMarketQuestion, isOfferQuestion, marketStats, parseOfferQuery, searchOffers } from "./offer-search";
import type { AgentAnswer } from "./orchestrator";

export type MentorKind = "idea" | "code" | "interview";
export type MentorFacts = {
  totalOffers: number; scopeOffers: number; domain: string | null; targetRole: RoleId | null;
  topTools: { label: string; required: number; desired: number }[];
  learnFirst: { label: string; offers: number }[]; bonus: string[]; strengths: string[];
  bestOffer: { title: string; company: string | null; required: string[]; optional: string[] } | null;
};
export type MentorReply = { answer: AgentAnswer; engine: "local" | ProviderId; kind: MentorKind };

/* ------------------------------ Routage ------------------------------ */

const INTERVIEW = /(interroge.?moi|simul\w* (d.)?(un )?entretien|entretien (technique|blanc)|prepare.?moi (a|pour|a l.) ?(l.)?(entretien|soutenance)|soutenance|mock interview|interview me|quiz me|pose.?moi des questions|questions? d.entretien)/;
const STOP = /^(stop|fin|arrete|arreter|termine|terminer|end|quit|on arrete|c.est bon)\b/;
const CODE = /```|\b(ecri[st]|ecrire|genere|generer|code.?moi|write|generate|implemente\w*|implement|corrige\w*|fix|debug\w*|debogu\w*|refactor\w*|optimise\w*|review)\b.{0,60}\b(code|fonction|function|script|classe|class|composant|component|dockerfile|docker.?compose|yaml|manifest|helm|terraform|requete|query|sql|api|endpoint|tests?|bug|programme|pipeline)\b|\b(traceback|exception|stack ?trace|segmentation fault|nullpointer\w*|typeerror|syntaxerror|erreur de compilation|undefined is not)\b/;
const IDEA = /((idee|idees|idea|ideas|propose|suggere|suggest|recommande)\w*.{0,40}(projet|project|github|portfolio))|projet github|mini.?projet|side project|quel projet|what project|developp\w* (mon|une|cette) idee|architecture (de|pour) (mon|un) projet|feuille de route.{0,25}projet|roadmap.{0,25}project|comment (realiser|construire|developper) (mon|un) projet/;
export const INTERVIEW_TITLE = { fr: "Simulation d'entretien", en: "Interview simulation" };

/** Mode mentor demandé par le message (ou poursuite d'une simulation d'entretien), sinon null. */
export function mentorKind(message: string, history: ChatTurn[]): MentorKind | "interview_stop" | null {
  const n = normalizeKey(message);
  const last = normalizeKey([...history].reverse().find((m) => m.role === "assistant")?.content ?? "");
  const inInterview = last.startsWith(normalizeKey(INTERVIEW_TITLE.fr)) || last.startsWith(normalizeKey(INTERVIEW_TITLE.en));
  if (inInterview && STOP.test(n)) return "interview_stop";
  if (INTERVIEW.test(n)) return "interview";
  // Pendant un entretien : une demande explicite d'un autre mode (code, idée, offres, marché) sort de l'entretien.
  if (inInterview && !CODE.test(n) && !IDEA.test(n) && !isOfferQuestion(message) && !isMarketQuestion(message)) return "interview";
  if (CODE.test(n) || /```/.test(message)) return "code";
  if (IDEA.test(n)) return "idea";
  return null;
}

/* ------------------------------ Faits de la plateforme ------------------------------ */

/** Faits réels (offres publiées) : outils demandés, écarts de l'étudiant, offre la plus proche. */
export function buildMentorFacts(offers: RecommendedOffer[], message: string, ref: { cities: string[]; skills: SkillEntry[] }, targetRole: RoleId | null): MentorFacts {
  const q = parseOfferQuery(message, { ...ref, companies: [] });
  if (!q.domain && targetRole) q.domain = roleDef(targetRole).domains[0] ?? null;
  // Les outils cités dans une demande de projet décrivent la stack voulue, pas un filtre d'offres.
  const r = searchOffers(offers, { ...q, tools: [], compare: false, gap: true }, 3);
  // Domaine déduit du poste visé : ajouté au périmètre des statistiques (mot-clé reconnu par marketStats).
  const SCOPE_WORD: Record<string, string> = { ai_ml: "ia", data: "data", cybersecurity: "cyber", devops_platform: "devops", cloud: "cloud", networks_telecom: "telecom", business_systems: "erp", software_development: "web" };
  const scopeMsg = q.domain && !parseOfferQuery(message, { ...ref, companies: [] }).domain && SCOPE_WORD[q.domain] ? `${message} ${SCOPE_WORD[q.domain]}` : message;
  const stats = marketStats(offers, scopeMsg, ref);
  const best = r.offers[0] ? offers.find((o) => o.id === r.offers[0].id) : undefined;
  const label = (o: RecommendedOffer, id: string) => o.rules.labels?.[id] ?? id;
  return {
    totalOffers: offers.length, scopeOffers: stats.total, domain: q.domain, targetRole,
    topTools: stats.tools.slice(0, 10).map((t) => ({ label: t.label, required: t.required, desired: t.desired })),
    learnFirst: r.plan.learnFirst, bonus: r.plan.bonus.map((b) => b.label), strengths: r.plan.strengths,
    bestOffer: best ? {
      title: best.title, company: best.company,
      required: best.rules.projects.requiredTools.map((t) => label(best, t.skill_id)),
      optional: best.rules.projects.desiredTools.map((t) => label(best, t.skill_id)),
    } : null,
  };
}

/** Retire hors blocs de code toute ligne citant un nombre d'offres / un pourcentage d'offres absent des faits. */
export function stripUngroundedPlatformClaims(md: string, facts: MentorFacts): { text: string; removed: number } {
  const allowed = new Set((JSON.stringify(facts).match(/\d+/g) ?? []));
  const claim = /(\d+(?:[.,]\d+)?)\s*(?:%\s*(?:des|of)\s*|\/\s*\d+\s*|\s)(?:des\s+|of\s+(?:the\s+)?)?(?:offres?|offers?)\b/gi;
  let inCode = false;
  let removed = 0;
  const out = md.split("\n").filter((line) => {
    if (/^\s*```/.test(line)) { inCode = !inCode; return true; }
    if (inCode) return true;
    const bad = [...line.matchAll(claim)].some((m) => !allowed.has(m[1].replace(/[.,]\d+$/, "")));
    if (bad) removed++;
    return !bad;
  });
  return { text: out.join("\n"), removed };
}

/* ------------------------------ Gabarits d'idées (repli sans LLM) ------------------------------ */

type Bi = { fr: string; en: string };
type Family = "rag" | "data" | "devops" | "soc" | "web";
type Tpl = { title: Bi; pitch: Bi; stack: string[]; architecture: Bi; choices: Bi[]; steps: Bi[]; tree: string; pillars: Bi[]; metrics: Bi };
const b = (fr: string, en: string): Bi => ({ fr, en });
const TPL: Record<Family, Tpl> = {
  rag: {
    title: b("Assistant RAG métier sur documentation interne", "Domain RAG assistant over internal documentation"),
    pitch: b("Un chatbot qui répond aux questions des équipes (procédures, contrats, FAQ) en citant ses sources, avec évaluation automatique des réponses.", "A chatbot answering team questions (procedures, contracts, FAQ) with cited sources and automatic answer evaluation."),
    stack: ["Python", "LangChain", "FastAPI", "Docker", "PostgreSQL"],
    architecture: b("Ingestion (PDF / Markdown) → découpage en passages → embeddings → base vectorielle (pgvector) → récupération top-k + reranking → LLM avec prompt ancré → API FastAPI → interface web.", "Ingestion (PDF / Markdown) → chunking → embeddings → vector store (pgvector) → top-k retrieval + reranking → grounded LLM prompt → FastAPI → web UI."),
    choices: [
      b("RAG plutôt que fine-tuning : les documents changent souvent, le RAG se met à jour sans réentraîner et cite ses sources ; le fine-tuning sert au style, pas aux faits.", "RAG over fine-tuning: documents change often, RAG updates without retraining and cites sources; fine-tuning shapes style, not facts."),
      b("pgvector plutôt qu'un service vectoriel dédié : une seule base PostgreSQL, SQL et filtres métier ; un service dédié ne se justifie qu'à très grande échelle.", "pgvector over a dedicated vector service: one PostgreSQL database with SQL filters; a dedicated service only pays off at very large scale."),
      b("FastAPI plutôt que Flask : validation Pydantic, async natif pour les appels LLM, documentation OpenAPI automatique.", "FastAPI over Flask: Pydantic validation, native async for LLM calls, automatic OpenAPI docs."),
    ],
    steps: [
      b("Données : 30 à 100 documents publics ou anonymisés, script d'ingestion idempotent.", "Data: 30 to 100 public or anonymised documents, idempotent ingestion script."),
      b("Récupération : découpage, embeddings, recherche top-k, puis reranking.", "Retrieval: chunking, embeddings, top-k search, then reranking."),
      b("Génération : prompt ancré, citations obligatoires, refus si la réponse n'est pas dans les sources.", "Generation: grounded prompt, mandatory citations, refusal when the answer is not in the sources."),
      b("Évaluation : 30 questions de référence, taux de réponses fidèles et latence p95.", "Evaluation: 30 reference questions, faithfulness rate and p95 latency."),
      b("Déploiement : Docker Compose (API + base), démo publique et README avec captures.", "Deployment: Docker Compose (API + DB), public demo and README with screenshots."),
    ],
    tree: "rag-assistant/\n├── app/            # API FastAPI (routes, schémas Pydantic)\n├── rag/            # ingestion, retriever, prompts\n├── eval/           # questions de référence + script d'évaluation\n├── tests/          # pytest\n├── docker-compose.yml\n└── README.md",
    pillars: [b("Ancrage et hallucinations : citations, seuil de similarité, refus explicite.", "Grounding and hallucinations: citations, similarity threshold, explicit refusal."), b("Sécurité : filtrage des documents par droits, injection de prompt, secrets hors du code.", "Security: per-user document filtering, prompt injection, secrets out of code."), b("Limites : coût et latence du LLM, qualité du découpage.", "Limits: LLM cost and latency, chunking quality.")],
    metrics: b("Fidélité des réponses, précision de la récupération (hit@k), latence p95, coût par requête.", "Answer faithfulness, retrieval precision (hit@k), p95 latency, cost per request."),
  },
  data: {
    title: b("Pipeline Lakehouse de bout en bout avec PySpark", "End-to-end Lakehouse pipeline with PySpark"),
    pitch: b("Ingestion de données publiques (open data marocain, transports, énergie), couches bronze / silver / gold, contrôles qualité et tableau de bord.", "Ingest public data (Moroccan open data, transport, energy), bronze / silver / gold layers, quality checks and a dashboard."),
    stack: ["Python", "Apache Spark", "SQL", "Apache Airflow", "Power BI"],
    architecture: b("Sources → ingestion planifiée (Airflow) → bronze (brut) → silver (nettoyé, typé) → gold (agrégats métier) → tableau de bord ; contrôles qualité entre chaque couche.", "Sources → scheduled ingestion (Airflow) → bronze (raw) → silver (clean, typed) → gold (business aggregates) → dashboard; quality checks between layers."),
    choices: [
      b("PySpark plutôt qu'un script pandas local : passe à l'échelle et correspond aux offres Big Data ; pandas reste plus simple sous quelques Go.", "PySpark over a local pandas script: scales and matches Big Data offers; pandas stays simpler under a few GB."),
      b("Airflow plutôt que cron : dépendances, reprises et historique des exécutions.", "Airflow over cron: dependencies, retries and run history."),
      b("Format Delta / Parquet plutôt que CSV : schéma, compression et lectures rapides.", "Delta / Parquet over CSV: schema, compression and fast reads."),
    ],
    steps: [
      b("Choisir 2 sources publiques et documenter leur schéma.", "Pick 2 public sources and document their schema."),
      b("Ingestion bronze idempotente, puis nettoyage silver avec tests de qualité.", "Idempotent bronze ingestion, then silver cleaning with quality tests."),
      b("Modèle gold (faits / dimensions) et requêtes SQL métier.", "Gold model (facts / dimensions) and business SQL queries."),
      b("Orchestration Airflow avec reprises, puis tableau de bord.", "Airflow orchestration with retries, then a dashboard."),
      b("Docker Compose pour lancer tout le projet en une commande.", "Docker Compose to run the whole project with one command."),
    ],
    tree: "lakehouse/\n├── dags/           # DAG Airflow\n├── jobs/           # jobs PySpark bronze/silver/gold\n├── quality/        # règles de qualité\n├── sql/            # requêtes métier\n├── tests/\n├── docker-compose.yml\n└── README.md",
    pillars: [b("Qualité des données : schémas, doublons, valeurs manquantes.", "Data quality: schemas, duplicates, missing values."), b("Idempotence et reprises : relancer sans dupliquer.", "Idempotency and retries: rerun without duplicates."), b("Limites : volumétrie réelle, coût du cluster.", "Limits: real volume, cluster cost.")],
    metrics: b("Durée d'exécution, taux de lignes rejetées, fraîcheur des données.", "Run duration, rejected row rate, data freshness."),
  },
  devops: {
    title: b("API sécurisée conteneurisée avec CI/CD et déploiement Kubernetes", "Secure containerised API with CI/CD and Kubernetes deployment"),
    pitch: b("Une API métier simple, livrée comme en entreprise : image Docker, pipeline CI/CD avec scans de sécurité, déploiement Kubernetes et supervision.", "A simple business API shipped like in industry: Docker image, CI/CD with security scans, Kubernetes deployment and monitoring."),
    stack: ["Docker", "Kubernetes", "GitLab CI", "Terraform", "Prometheus"],
    architecture: b("Code → CI (tests, analyse statique, scan d'image) → registre → déploiement Kubernetes (Deployment, Service, Ingress, HPA) → métriques Prometheus et tableaux Grafana.", "Code → CI (tests, static analysis, image scan) → registry → Kubernetes deployment (Deployment, Service, Ingress, HPA) → Prometheus metrics and Grafana dashboards."),
    choices: [
      b("Kubernetes plutôt que docker run sur une VM : montée en charge, redémarrages et déploiements progressifs ; une VM suffit pour un service unique sans trafic.", "Kubernetes over docker run on a VM: scaling, restarts and rolling deploys; a VM is enough for a single low-traffic service."),
      b("Terraform plutôt que des clics dans la console : infrastructure versionnée et reproductible.", "Terraform over console clicks: versioned, reproducible infrastructure."),
      b("Image multi-étapes non-root : surface d'attaque et taille réduites.", "Multi-stage non-root image: smaller attack surface and size."),
    ],
    steps: [
      b("API minimale avec tests et endpoint /health.", "Minimal API with tests and a /health endpoint."),
      b("Dockerfile multi-étapes, puis Docker Compose local.", "Multi-stage Dockerfile, then local Docker Compose."),
      b("Pipeline CI : tests, lint, scan d'image (Trivy), publication.", "CI pipeline: tests, lint, image scan (Trivy), publish."),
      b("Manifests Kubernetes (ou Helm) sur un cluster local kind / minikube.", "Kubernetes manifests (or Helm) on a local kind / minikube cluster."),
      b("Supervision Prometheus / Grafana et test de montée en charge.", "Prometheus / Grafana monitoring and a load test."),
    ],
    tree: "secure-api/\n├── src/\n├── tests/\n├── Dockerfile\n├── k8s/            # deployment, service, ingress, hpa\n├── infra/          # Terraform\n├── .gitlab-ci.yml\n└── README.md",
    pillars: [b("Sécurité de la chaîne : secrets, scans, images minimales.", "Supply-chain security: secrets, scans, minimal images."), b("Fiabilité : probes, limites de ressources, rollback.", "Reliability: probes, resource limits, rollback."), b("Limites : coût d'un cluster réel, complexité opérationnelle.", "Limits: real cluster cost, operational complexity.")],
    metrics: b("Durée du pipeline, temps de déploiement, latence p95, taux d'erreur.", "Pipeline duration, deploy time, p95 latency, error rate."),
  },
  soc: {
    title: b("Mini-SOC : détection d'intrusions et règles SIEM", "Mini-SOC: intrusion detection and SIEM rules"),
    pitch: b("Un laboratoire qui collecte les journaux de machines de test, détecte des attaques simulées (force brute, scan, élévation de privilèges) et produit des alertes documentées.", "A lab collecting logs from test machines, detecting simulated attacks (brute force, scan, privilege escalation) and producing documented alerts."),
    stack: ["Linux", "Splunk", "Wireshark", "Python", "Elasticsearch"],
    architecture: b("Machines de test → agents de collecte → SIEM (indexation) → règles de corrélation → alertes → playbooks de réponse et rapport d'incident.", "Test machines → collection agents → SIEM (indexing) → correlation rules → alerts → response playbooks and incident report."),
    choices: [
      b("Règles de corrélation écrites plutôt qu'alertes par défaut : moins de faux positifs, logique expliquée en entretien.", "Hand-written correlation rules over default alerts: fewer false positives, logic you can explain in an interview."),
      b("Attaques rejouées (Atomic Red Team) plutôt qu'imaginées : résultats mesurables.", "Replayed attacks (Atomic Red Team) over imagined ones: measurable results."),
    ],
    steps: [
      b("Monter 2 machines virtuelles et centraliser leurs journaux.", "Set up 2 VMs and centralise their logs."),
      b("Écrire 5 règles de détection associées à MITRE ATT&CK.", "Write 5 detection rules mapped to MITRE ATT&CK."),
      b("Rejouer les attaques, mesurer détection et faux positifs.", "Replay attacks, measure detection and false positives."),
      b("Rédiger playbooks et rapport d'incident type.", "Write playbooks and a sample incident report."),
    ],
    tree: "mini-soc/\n├── lab/            # VM, configuration des agents\n├── rules/          # règles SIEM + mapping ATT&CK\n├── attacks/        # scénarios rejoués\n├── playbooks/\n└── README.md",
    pillars: [b("Couverture de détection (ATT&CK) et faux positifs.", "Detection coverage (ATT&CK) and false positives."), b("Éthique et périmètre : uniquement sur ton laboratoire.", "Ethics and scope: only on your own lab."), b("Limites : environnement réduit, pas de trafic réel.", "Limits: small environment, no real traffic.")],
    metrics: b("Taux de détection, faux positifs, temps moyen de détection.", "Detection rate, false positives, mean time to detect."),
  },
  web: {
    title: b("Plateforme web full-stack avec authentification et rôles", "Full-stack web platform with authentication and roles"),
    pitch: b("Une application métier (réservations, suivi de stock ou gestion de tickets) avec API typée, rôles, tests et déploiement continu.", "A business app (bookings, stock tracking or ticketing) with a typed API, roles, tests and continuous deployment."),
    stack: ["React", "TypeScript", "Node.js", "PostgreSQL", "Docker"],
    architecture: b("Front React / Next.js → API REST typée (validation) → PostgreSQL avec migrations → authentification et rôles → CI (tests) → déploiement.", "React / Next.js front → typed REST API (validation) → PostgreSQL with migrations → authentication and roles → CI (tests) → deployment."),
    choices: [
      b("TypeScript de bout en bout plutôt que JavaScript : erreurs détectées avant l'exécution, contrats d'API partagés.", "End-to-end TypeScript over JavaScript: errors caught before runtime, shared API contracts."),
      b("PostgreSQL plutôt que MongoDB : données relationnelles et transactions pour ce type d'application.", "PostgreSQL over MongoDB: relational data and transactions for this kind of app."),
    ],
    steps: [
      b("Modéliser les données et écrire les migrations.", "Model the data and write migrations."),
      b("API avec validation des entrées et tests.", "API with input validation and tests."),
      b("Interface, authentification et rôles.", "UI, authentication and roles."),
      b("Tests de bout en bout, CI et déploiement avec démo publique.", "End-to-end tests, CI and deployment with a public demo."),
    ],
    tree: "app/\n├── web/            # front React / Next.js\n├── api/            # routes, validation, services\n├── db/             # migrations\n├── tests/\n├── Dockerfile\n└── README.md",
    pillars: [b("Validation et sécurité : entrées, droits par rôle, mots de passe.", "Validation and security: inputs, role permissions, passwords."), b("Qualité : tests unitaires et de bout en bout.", "Quality: unit and end-to-end tests."), b("Limites : montée en charge, cache.", "Limits: scaling, caching.")],
    metrics: b("Couverture de tests, temps de réponse, score Lighthouse.", "Test coverage, response time, Lighthouse score."),
  },
};
const FAMILY_WORDS: [Family, RegExp][] = [
  ["rag", /\b(rag|llm|chatbot|genai|agents?|nlp|ia generative|generative)\b/],
  ["soc", /\b(cyber\w*|soc|siem|securite|security|pentest|intrusion)\b/],
  ["devops", /\b(devops|devsecops|kubernetes|k8s|docker|ci.?cd|cloud|terraform)\b/],
  ["data", /\b(data|pyspark|spark|lakehouse|etl|pipeline|bi|big data)\b/],
  ["web", /\b(web|react|next|full.?stack|front|back.?end|mobile|spring)\b/],
];
const FAMILY_BY_DOMAIN: Record<string, Family> = { ai_ml: "rag", data: "data", devops_platform: "devops", cloud: "devops", systems_infrastructure: "devops", networks_telecom: "devops", cybersecurity: "soc", software_development: "web", business_systems: "web" };
export function pickFamily(message: string, facts: MentorFacts): Family {
  const n = normalizeKey(message);
  return FAMILY_WORDS.find(([, re]) => re.test(n))?.[0] ?? FAMILY_BY_DOMAIN[facts.domain ?? ""] ?? "web";
}

const marketLines = (labels: string[], f: MentorFacts, lang: Lang) => {
  const en = lang === "en";
  return labels.map((l) => f.topTools.find((t) => normalizeKey(t.label) === normalizeKey(l))).filter((t): t is MentorFacts["topTools"][number] => Boolean(t))
    .map((t) => `- ${t.label} : ${t.required + t.desired}/${f.scopeOffers} ${en ? "offers" : "offres"} (${t.required} ${en ? "required" : "indispensable"}, ${t.desired} ${en ? "nice-to-have" : "souhaitable"})`);
};

export function ideaMarkdown(message: string, f: MentorFacts, lang: Lang): { title: string; summary: string; body: string } {
  const en = lang === "en";
  const L = (x: Bi) => x[lang];
  const t = TPL[pickFamily(message, f)];
  const stack = [...new Set([...t.stack, ...f.learnFirst.map((x) => x.label).slice(0, 2)])];
  // Flux court : problème & objectif, étapes, technologies. Le reste seulement s'il est demandé explicitement.
  const n = normalizeKey(message);
  const asks = (re: RegExp) => re.test(n);
  const parts = [
    `### ${L(t.title)}`,
    `**${en ? "Problem & goal" : "Problème & objectif"}** : ${L(t.pitch)}`,
    `**${en ? "Steps" : "Étapes"}**`, ...t.steps.map((s, i) => `${i + 1}. ${L(s)}`),
    `**${en ? "Technologies" : "Technologies"}** : ${stack.join(", ")}`,
  ];
  if (asks(/\b(architecture|archi|flux de donnees|data flow)\b/)) parts.push(`**Architecture** : ${L(t.architecture)}`);
  if (asks(/\b(alternatives?|plutot|versus|vs|compar\w*|pourquoi ce choix|why)\b/)) parts.push(`**${en ? "Alternatives" : "Alternatives"}**`, ...t.choices.map((c) => `- ${L(c)}`));
  if (asks(/\b(arborescence|structure|depot|repo|repository)\b/)) parts.push("```text", t.tree, "```");
  if (asks(/\b(workflow|vibe.?coding|claude|gemini|outils? (de )?dev|productivite)\b/)) parts.push(
    `**Workflow**`,
    en ? "- Claude Code: scaffold, refactor and write tests; review every diff." : "- Claude Code : structurer, refactorer et écrire les tests ; relis chaque modification.",
    en ? "- Gemini: brainstorm architecture, unblock errors, draft the README." : "- Gemini : brainstorming d'architecture, déblocage, rédaction du README.",
    en ? "- Git: one branch per feature, small pull requests, CI on every push." : "- Git : une branche par fonctionnalité, petites pull requests, CI à chaque push.",
  );
  if (asks(/\b(piliers?|securite|security|limites?|limits?|metriques?|metrics?)\b/)) parts.push(`**${en ? "Pillars" : "Piliers"}**`, ...t.pillars.map((p) => `- ${L(p)}`), `- ${en ? "Metrics" : "Métriques"} : ${L(t.metrics)}`);
  if (asks(/\b(demande|marche|market|offres?|offers?)\b/)) {
    const market = marketLines(stack, f, lang);
    if (market.length) parts.push(`**${en ? "Demand in the database" : "Demande dans la base"}**`, ...market);
  }  return { title: L(t.title), summary: L(t.pitch), body: parts.join("\n") };
}

/* ------------------------------ Simulation d'entretien (repli sans LLM) ------------------------------ */

type Pillar = { name: Bi; q: Bi; model: Bi; keys: RegExp };
export const PILLARS: Pillar[] = [
  { name: b("Architecture", "Architecture"), q: b("Pourquoi cette architecture et pas une alternative plus simple ? Quel compromis as-tu accepté ?", "Why this architecture rather than a simpler alternative? Which trade-off did you accept?"), model: b("« J'ai choisi X plutôt que Y parce que [contrainte mesurée] ; le compromis est [coût / complexité], acceptable car [chiffre ou besoin]. Si le volume doublait, je ferais Z. »", "“I chose X over Y because [measured constraint]; the trade-off is [cost / complexity], acceptable because [number or need]. If volume doubled, I would do Z.”"), keys: /(plutot que|au lieu de|compromis|instead|rather than|trade.?off|parce que|because)/ },
  { name: b("Données", "Data"), q: b("D'où viennent tes données, comment les nettoies-tu et comment évites-tu de traiter deux fois la même chose ?", "Where does your data come from, how do you clean it and how do you avoid processing it twice?"), model: b("« Sources : [...]. Nettoyage : schéma validé, doublons supprimés par clé. L'ingestion est idempotente (upsert), donc relançable sans doublon. »", "“Sources: [...]. Cleaning: validated schema, duplicates removed by key. Ingestion is idempotent (upsert), so it can be rerun without duplicates.”"), keys: /(source|nettoy|clean|schema|doublon|duplicate|idempot|upsert)/ },
  { name: b("Robustesse", "Robustness"), q: b("Que se passe-t-il quand un composant tombe ou répond lentement (ou, pour un LLM, quand il hallucine) ?", "What happens when a component fails or is slow (or, for an LLM, when it hallucinates)?"), model: b("« Délai maximal et reprises avec backoff, repli dégradé, et pour le LLM : réponses ancrées sur les sources, seuil de similarité et refus explicite. Je mesure la latence p95. »", "“Timeouts and retries with backoff, a degraded fallback, and for the LLM: answers grounded on sources, a similarity threshold and explicit refusal. I track p95 latency.”"), keys: /(timeout|delai|retry|reprise|fallback|repli|hallucin|seuil|threshold|p95|latence|latency)/ },
  { name: b("Tests", "Testing"), q: b("Comment prouves-tu que ton projet fonctionne ? Quels tests as-tu écrits et qu'est-ce qu'ils ne couvrent pas ?", "How do you prove your project works? Which tests did you write and what do they not cover?"), model: b("« Tests unitaires sur la logique métier, tests d'intégration sur l'API, exécutés en CI à chaque push ; couverture de [x] %. Non couvert : la charge réelle, que je teste avec [outil]. »", "“Unit tests on business logic, integration tests on the API, run in CI on every push; [x]% coverage. Not covered: real load, which I test with [tool].”"), keys: /(test|pytest|jest|junit|ci|couverture|coverage|assert)/ },
  { name: b("Déploiement", "Deployment"), q: b("Comment déploies-tu et comment reviens-tu en arrière si une version casse la production ?", "How do you deploy and how do you roll back if a release breaks production?"), model: b("« Image Docker construite en CI, déployée progressivement ; une sonde de santé bloque une version défaillante et le rollback est une commande. »", "“Docker image built in CI, rolled out progressively; a health probe blocks a faulty release and rollback is one command.”"), keys: /(docker|kubernetes|ci|cd|deploi|deploy|rollback|retour arriere|health|sonde)/ },
  { name: b("Sécurité", "Security"), q: b("Quelles données sensibles manipules-tu et comment les protèges-tu (entrées, secrets, droits) ?", "Which sensitive data do you handle and how do you protect it (inputs, secrets, permissions)?"), model: b("« Validation de toutes les entrées, secrets dans des variables d'environnement, droits par rôle et journalisation des accès. »", "“All inputs validated, secrets in environment variables, role-based permissions and access logging.”"), keys: /(validation|valide|secret|role|droit|permission|chiffr|encrypt|injection|auth)/ },
  { name: b("Limites et métriques", "Limits and metrics"), q: b("Quelles sont les limites de ton projet et quelles métriques prouvent sa valeur ?", "What are your project's limits and which metrics prove its value?"), model: b("« Limites : [volume, coût, cas non gérés]. Métriques : [précision, latence p95, taux d'erreur] mesurées sur [jeu de test], avec la prochaine amélioration prévue. »", "“Limits: [volume, cost, unhandled cases]. Metrics: [accuracy, p95 latency, error rate] measured on [test set], with the next planned improvement.”"), keys: /(limite|limit|metri|precision|accuracy|recall|f1|latence|latency|%|\d)/ },
];

const interviewTurns = (history: ChatTurn[]) => history.filter((m) => m.role === "assistant" && /^(simulation d.entretien|interview simulation)/.test(normalizeKey(m.content))).length;

export function evaluateAnswer(answer: string, pillar: Pillar, lang: Lang): { solid: string[]; missing: string[] } {
  const en = lang === "en";
  const n = normalizeKey(answer);
  const words = n.split(/\s+/).filter(Boolean).length;
  const checks: [boolean, string, string][] = [
    [pillar.keys.test(n), en ? `covers the ${pillar.name.en.toLowerCase()} point` : `répond sur le point « ${pillar.name.fr} »`, en ? `address ${pillar.name.en.toLowerCase()} directly` : `traiter directement « ${pillar.name.fr} »`],
    [/(parce que|car |plutot que|au lieu de|compromis|because|instead|rather than|trade.?off)/.test(n), en ? "justifies a choice" : "justifie un choix", en ? "a justification (why, versus which alternative)" : "une justification (pourquoi, face à quelle alternative)"],
    [/\d/.test(n) || /(latence|precision|recall|p95|ms\b|seconde|%)/.test(n), en ? "gives a measurable element" : "donne un élément mesurable", en ? "a number or metric (latency, accuracy, volume)" : "un chiffre ou une métrique (latence, précision, volume)"],
    [/(docker|kubernetes|fastapi|spring|postgres|redis|kafka|spark|langchain|pgvector|faiss|airflow|terraform|prometheus|grafana|pytest|jest|github actions|gitlab|react|next)/.test(n), en ? "names concrete tools" : "cite des outils concrets", en ? "the concrete tools you used" : "les outils concrets utilisés"],
    [words >= 35, en ? "developed answer" : "réponse développée", en ? "a more developed answer (situation, action, result)" : "une réponse plus développée (contexte, action, résultat)"],
  ];
  return { solid: checks.filter((c) => c[0]).map((c) => c[1]), missing: checks.filter((c) => !c[0]).map((c) => c[2]) };
}

export function interviewMarkdown(message: string, history: ChatTurn[], f: MentorFacts, lang: Lang): { title: string; summary: string; body: string } {
  const en = lang === "en";
  const turn = interviewTurns(history);
  const answering = turn > 0;
  const next = PILLARS[turn % PILLARS.length];
  const prev = PILLARS[(turn - 1 + PILLARS.length) % PILLARS.length];
  const offerHint = f.bestOffer && turn % 2 === 0
    ? (en ? ` Bonus: the closest offer (“${f.bestOffer.title}”) requires ${f.bestOffer.required.join(", ")}; how does your project prove it?` : ` Bonus : l'offre la plus proche (« ${f.bestOffer.title} ») exige ${f.bestOffer.required.join(", ")} ; comment ton projet le prouve-t-il ?`)
    : "";
  const question = `${next.q[lang]}${offerHint}`;
  const parts: string[] = [];
  if (answering) {
    const e = evaluateAnswer(message, prev, lang);
    parts.push(`### ${en ? "Evaluation" : "Évaluation"}`, ...e.solid.map((s) => `- ✓ ${s}`), ...e.missing.map((m) => `- ✗ ${en ? "Missing" : "Manque"} : ${m}`));
    parts.push(`### ${en ? "Engineer-level answer (example)" : "Réponse niveau ingénieur (exemple)"}`, prev.model[lang]);
  } else {
    parts.push(en ? "I play a demanding Tech Lead. Answer as in a real PFE interview; type “stop” to end." : "Je joue un Tech Lead exigeant. Réponds comme en vrai entretien PFE ; écris « stop » pour terminer.");
  }
  parts.push(`### ${en ? "Next question" : "Question suivante"} (${next.name[lang]})`, `${en ? "Next question" : "Question suivante"} : ${question}`);
  return { title: `${INTERVIEW_TITLE[lang]} · ${en ? "question" : "question"} ${turn + 1}`, summary: question, body: parts.join("\n") };
}

/* ------------------------------ Réponse (LLM puis repli) ------------------------------ */

const firstLine = (md: string) => md.split("\n").map((l) => l.replace(/^#+\s*|\*\*/g, "").trim()).find((l) => l.length > 20 && !l.startsWith("```"))?.slice(0, 280) ?? "";

export async function mentorReply(input: { kind: MentorKind; message: string; history: ChatTurn[]; lang: Lang; facts: MentorFacts }, deps: LlmDeps = {}): Promise<MentorReply> {
  const { kind, message, history, lang, facts } = input;
  const en = lang === "en";
  const env = deps.env ?? process.env;
  if (extractionEnabled(env)) {
    const system = `${kind === "interview" ? INTERVIEW_PROMPT : MENTOR_PROMPT}\nRéponds uniquement en ${en ? "anglais" : "français"}.\nPLATFORM_FACTS:\n${JSON.stringify(facts)}`;
    // callText réduit l'historique aux 6 derniers messages (tronqués) : moins de tokens, réponse plus rapide.
    const turns: ChatTurn[] = [...history.map((m) => ({ role: m.role, content: m.content })), { role: "user", content: message }];
    const r = await callText(system, turns, { ...deps, maxTokens: MENTOR_MAX_TOKENS, temperature: MENTOR_TEMPERATURE, timeoutMs: deps.timeoutMs ?? MENTOR_TIMEOUT_MS, deadlineMs: deps.deadlineMs ?? LLM_BUDGET.generationDeadlineMs, skipPaused: deps.skipPaused ?? true }).catch(() => null);
    if (r) {
      const { text } = stripUngroundedPlatformClaims(r.text, facts);
      const q = [...text.matchAll(/(?:Question suivante|Next question)\s*:\s*(.+)/gi)].at(-1)?.[1]?.trim();
      const title = kind === "interview" ? `${INTERVIEW_TITLE[lang]} · ${en ? "question" : "question"} ${interviewTurns(history) + 1}`
        : kind === "code" ? (en ? "Code" : "Code") : (en ? "GitHub project mentor" : "Mentor projet GitHub");
      return { kind, engine: r.provider, answer: { title, summary: (kind === "interview" ? q : null) ?? firstLine(text), sections: [], actions: [], body: text } };
    }
  }
  if (kind === "interview") {
    const m = interviewMarkdown(message, history, facts, lang);
    return { kind, engine: "local", answer: { ...m, sections: [], actions: [] } };
  }
  if (kind === "code") {
    return {
      kind, engine: "local",
      answer: {
        title: en ? "Code generation" : "Génération de code",
        summary: en ? "Rich code generation needs an AI provider: set GROQ_API_KEY or GEMINI_API_KEY (AI_PROVIDER)." : "La génération de code riche nécessite un fournisseur IA : configure GROQ_API_KEY ou GEMINI_API_KEY (AI_PROVIDER).",
        sections: [], actions: [],
        body: en
          ? "Meanwhile: paste the exact error and the smallest code that reproduces it, say what you expected, and I will guide the debugging step by step."
          : "En attendant : colle l'erreur exacte et le plus petit code qui la reproduit, précise ce que tu attendais, et je te guide pas à pas dans le débogage.",
      },
    };
  }
  const m = ideaMarkdown(message, facts, lang);
  return { kind, engine: "local", answer: { ...m, sections: [], actions: [{ label: en ? "Add the project to my profile" : "Ajouter le projet à mon profil", href: "/student/profile?add=project" }] } };
}

/* ------------------------------ Projet inspecté : explication (mode A) et entretien (mode B) ------------------------------ */

export type ProjectQuery = {
  mode: ProjectMode; message: string; history: ChatTurn[]; lang: Lang;
  session: ProjectSession | null; ref: RepoRef | null; pasted: Pasted | null; answering: boolean;
  /** Nom de projet cité sans URL (« ressurect ») : résolu en dépôt avant inspection. */
  projectName?: string | null;
  /** Intention détectée par le routage sémantique (forme de la réponse, sujet visé, détail de code demandé). */
  hint?: ProjectHint | null;
};
export type ProjectTrace = { label: string; ms: number; ok: boolean; detail?: string };
export type ProjectReply = { answer: AgentAnswer; engine: "local" | ProviderId; session: ProjectSession | null; traces: ProjectTrace[]; mode: ProjectMode; fallbackReason?: string | null };
/** Raison du repli local après un appel LLM manqué : détail des tentatives (404, 429, délai...), sinon état des fournisseurs. */
const whyLocal = (env: Record<string, string | undefined>, sink: ProviderAttempt[]) => describeAttempts(sink) || llmStatus(env).reason || "réponse du modèle rejetée par la validation";
export type ProjectDeps = LlmDeps & {
  /** Liens GitHub déjà présents dans le profil étudiant (projets), lus à la demande. */
  profileUrls?: () => Promise<string[]>;
  /** Limite d'inspections réseau par utilisateur : false => refus poli. */
  allowFetch?: () => boolean;
  /** Nom d'utilisateur GitHub du profil (student_profiles.github_username) : sert à résoudre un nom de projet en dépôt. */
  githubUsername?: () => Promise<string | null>;
};

const filesLabel = (n: number, lang: Lang) => (lang === "en" ? `${n} file${n === 1 ? "" : "s"} read` : n === 1 ? "1 fichier lu" : `${n} fichiers lus`);
/** Message quand le nom cité ne désigne pas un dépôt unique : liste des dépôts publics trouvés et demande de l'URL. */
export function repoNotResolved(name: string, res: Extract<Awaited<ReturnType<typeof resolveRepoByName>>, { ok: false }>, lang: Lang): string {
  const en = lang === "en";
  const list = res.candidates.length ? res.candidates.slice(0, 20).map((c) => `- ${c}`).join("\n") : "";
  const ask = en ? "Send me the exact URL (https://github.com/owner/repo) of the right repository." : "Envoie-moi l'URL exacte (https://github.com/owner/repo) du bon dépôt.";
  const who = res.username ? ` github.com/${res.username}` : "";
  switch (res.reason) {
    case "ambiguous": return `${en ? `Several repositories match “${name}”:` : `Plusieurs dépôts correspondent à « ${name} » :`}\n${list}\n\n${ask}`;
    case "none": return `${en ? `No public repository matches “${name}” on${who}.` : `Aucun dépôt public ne correspond à « ${name} » sur${who}.`}${list ? `\n${en ? "Public repositories found:" : "Dépôts publics trouvés :"}\n${list}` : ""}\n\n${ask}`;
    case "no_username": return en ? `I don't know your GitHub username yet, so I can't look up “${name}”. Add it to your profile or send me the repository URL (https://github.com/owner/repo).` : `Je ne connais pas encore ton nom d'utilisateur GitHub, donc je ne peux pas chercher « ${name} ». Ajoute-le à ton profil ou envoie-moi l'URL du dépôt (https://github.com/owner/repo).`;
    default: return `${en ? `I could not list the public repositories of${who || " your GitHub account"} right now.` : `Je n'ai pas pu lister les dépôts publics de${who || " ton compte GitHub"} pour le moment.`} ${ask}`;
  }
}

/** Libellé de la trace : « Inspection GitHub · owner/repo · 12 fichiers lus » (la durée est ajoutée par l'interface). */
export const inspectionLabel = (repo: string, n: number, lang: Lang) =>
  `${repo === PASTED_REPO ? (lang === "en" ? "Pasted content analysis" : "Analyse du contenu collé") : (lang === "en" ? "GitHub inspection" : "Inspection GitHub")} · ${repo} · ${filesLabel(n, lang)}`;

const knownPaths = (s: ProjectSession, extra: FileExcerpt[]) => new Set([...s.tree, ...s.analysis.inspectedFiles, ...extra.map((e) => e.path)]);

/** Retire, hors blocs de code, toute ligne qui cite un chemin de fichier absent du dépôt inspecté. */
export function stripUnknownFileClaims(md: string, known: Set<string>): { text: string; removed: number } {
  let inCode = false;
  let removed = 0;
  const out = md.split("\n").filter((line) => {
    if (/^\s*```/.test(line)) { inCode = !inCode; return true; }
    if (inCode) return true;
    const bad = citedPaths(line, { loose: true }).some((p) => !isKnownPath(p, known));
    if (bad) removed++;
    return !bad;
  });
  return { text: out.join("\n"), removed };
}

/** Fiche d'analyse en Markdown court (stack, architecture, idées clés, limites, fichiers lus). */
export function analysisMarkdown(s: ProjectSession, lang: Lang): string {
  const en = lang === "en";
  const a = s.analysis;
  const parts = [`### ${en ? "Analysis" : "Analyse"} · ${s.repo}`];
  if (a.stack.length) parts.push(`**Stack**`, ...a.stack.slice(0, 12).map((x) => `- ${x.name}${x.role ? ` : ${x.role}` : ""}`));
  parts.push(`**Architecture** : ${a.architecture}`);
  if (a.keyIdeas.length) parts.push(`**${en ? "Key ideas" : "Idées clés"}**`, ...a.keyIdeas.map((x) => `- ${x}`));
  if (a.tradeoffsAndLimits.length) parts.push(`**${en ? "Trade-offs & limits" : "Compromis & limites"}**`, ...a.tradeoffsAndLimits.map((x) => `- ${x}`));
  if (a.inspectedFiles.length) parts.push(`**${en ? "Files read" : "Fichiers lus"} (${a.inspectedFiles.length})** : ${a.inspectedFiles.map((f) => `\`${f}\``).join(", ")}`);
  if (s.treeTruncated) parts.push(en ? "_Large repository: only the most structuring paths are kept in memory._" : "_Gros dépôt : seuls les chemins les plus structurants sont gardés en mémoire._");
  return parts.join("\n");
}

function projectContext(s: ProjectSession, extra: FileExcerpt[]): string {
  return [
    "PROJECT_CONTEXT:", `REPO: ${s.repo}`, `ANALYSIS: ${JSON.stringify(s.analysis)}`,
    `TREE (${s.tree.length}${s.treeTruncated ? "+" : ""} fichiers) :`, s.tree.slice(0, 120).join("\n"),
    ...(extra.length ? ["EXTRAITS SUPPLÉMENTAIRES :", ...extra.map((e) => `### ${e.path}\n\`\`\`\n${e.text}\n\`\`\``)] : []),
  ].join("\n");
}

/** Concepts reconnus dans la fiche du projet : définition simple, rôle ici, question d'entretien associée. */
type Concept = { id: string; test: (c: string) => boolean; gloss: Bi; why: Bi; question: Bi };
const hits = (c: string, names: string[]) => names.filter((n) => c.includes(n)).length;
export const CONCEPTS: Concept[] = [
  { id: "rag", test: (c) => /\brag\b|retrieval|embedding|vector|pgvector|langchain|llamaindex/.test(c),
    gloss: b("Le RAG, c'est récupérer d'abord les bonnes données, puis demander au modèle de rédiger uniquement à partir d'elles.", "RAG means retrieving the right data first, then asking the model to write only from it."),
    why: b("Les réponses s'appuient sur des données réelles plutôt que sur la mémoire du modèle, ce qui limite les hallucinations.", "Answers rest on real data rather than the model's memory, which limits hallucinations."),
    question: b("Explique le RAG avec tes mots : que se passe-t-il entre la question de l'utilisateur et la réponse, et comment limites-tu les hallucinations ?", "Explain RAG in your own words: what happens between the user's question and the answer, and how do you limit hallucinations?") },
  { id: "cascade", test: (c) => hits(c, ["gemini", "groq", "mistral", "openrouter", "openai", "anthropic", "cascade"]) >= 2,
    gloss: b("Plusieurs fournisseurs de LLM sont appelés en cascade : si l'un atteint son quota ou tombe, le suivant prend le relais.", "Several LLM providers are called in a cascade: if one hits its quota or fails, the next takes over."),
    why: b("Un seul fournisseur gratuit se bloque vite (quotas, pannes) ; la cascade garde l'assistant disponible, avec un repli local en dernier recours.", "A single free provider blocks quickly (quotas, outages); the cascade keeps the assistant available, with a local fallback as a last resort."),
    question: b("Pourquoi utiliser plusieurs fournisseurs de LLM en cascade, et que se passe-t-il quand l'un atteint son quota ou tombe en panne ?", "Why use several LLM providers in a cascade, and what happens when one hits its quota or goes down?") },
  { id: "tokens", test: (c) => /quota|token|rate.?limit|cooldown/.test(c),
    gloss: b("Les tokens sont les unités facturées et limitées par les fournisseurs ; on les économise en réduisant l'historique et la taille des réponses.", "Tokens are the units providers bill and limit; you save them by trimming history and answer size."),
    why: b("Maîtriser les tokens évite d'épuiser les quotas gratuits et garde les réponses rapides.", "Controlling tokens avoids exhausting free quotas and keeps answers fast."),
    question: b("Comment maîtrises-tu la consommation de tokens et les quotas des fournisseurs ?", "How do you control token usage and provider quotas?") },
  { id: "rls", test: (c) => /\brls\b|row.?level|supabase|postgres/.test(c),
    gloss: b("La base de données applique elle-même les droits d'accès (sécurité au niveau des lignes) : chaque utilisateur ne voit que ses données.", "The database enforces access rights itself (row-level security): each user only sees their own data."),
    why: b("Les droits ne dépendent pas que du code applicatif : une erreur côté interface ne suffit pas à exposer des données.", "Rights do not depend only on application code: a UI mistake alone cannot expose data."),
    question: b("Comment les droits d'accès sont-ils garantis, et que se passe-t-il si le code applicatif oublie une vérification ?", "How are access rights guaranteed, and what happens if the application code forgets a check?") },
  { id: "auth", test: (c) => /auth|oauth|jwt|session|login/.test(c),
    gloss: b("L'authentification prouve qui est l'utilisateur ; les rôles décident ensuite ce qu'il a le droit de faire.", "Authentication proves who the user is; roles then decide what they are allowed to do."),
    why: b("Séparer identité et droits permet de protéger chaque espace (étudiant, recruteur) sans dupliquer la logique.", "Separating identity and rights protects each space (student, recruiter) without duplicating logic."),
    question: b("Comment l'utilisateur est-il identifié, et comment les rôles séparent-ils ce que chacun peut faire ?", "How is the user identified, and how do roles separate what each person can do?") },
  { id: "docker", test: (c) => /docker|container|kubernetes/.test(c),
    gloss: b("Docker empaquette l'application avec ses dépendances pour qu'elle tourne pareil partout.", "Docker packages the app with its dependencies so it runs the same everywhere."),
    why: b("Le déploiement devient reproductible : même image en local, en test et en production.", "Deployment becomes reproducible: same image locally, in test and in production."),
    question: b("Pourquoi conteneuriser ce projet, et comment le déploies-tu ou reviens-tu en arrière ?", "Why containerise this project, and how do you deploy or roll back?") },
  { id: "ci", test: (c) => /github actions|gitlab.?ci|\bci\b|workflow/.test(c),
    gloss: b("L'intégration continue lance automatiquement les vérifications à chaque modification du code.", "Continuous integration automatically runs checks on every code change."),
    why: b("Une régression est détectée avant la mise en production, pas par les utilisateurs.", "A regression is caught before production, not by users."),
    question: b("Que vérifie ton intégration continue à chaque modification, et qu'est-ce qu'elle ne détecte pas ?", "What does your continuous integration check on every change, and what does it not catch?") },
  { id: "tests", test: (c) => /vitest|jest|pytest|junit|\btests?\b|spec/.test(c),
    gloss: b("Les tests automatisés prouvent que les règles importantes fonctionnent et continuent de fonctionner.", "Automated tests prove the important rules work and keep working."),
    why: b("Ils protègent les règles métier lors des changements.", "They protect business rules during changes."),
    question: b("Comment prouves-tu que les règles importantes de ton projet fonctionnent, et qu'est-ce que tes tests ne couvrent pas ?", "How do you prove your project's key rules work, and what do your tests not cover?") },
];
/** Mots de la question qui désignent un concept (pour l'expliquer en premier). */
const CONCEPT_ASK: Record<string, RegExp> = {
  rag: /\brag\b|hallucin|retriev|embedding/, cascade: /cascade|llm|fournisseurs?|providers?|\bapi\b|gemini|groq|mistral|openrouter/, tokens: /tokens?|quotas?|rate.?limit/,
  rls: /\brls\b|row|droits|securite|security/, auth: /auth|login|connexion|roles?/, docker: /docker|conteneur|deploi|deploy/, ci: /\bci\b|integration continue|pipeline/, tests: /tests?|qualite/,
};
// Les limites négatives (« Aucune CI détectée ») décrivent une ABSENCE : elles ne prouvent jamais la présence d'un concept.
const ABSENCE = /^(aucun|aucune|no |not )/i;
const analysisCorpus = (s: ProjectSession) => normalizeKey([...s.analysis.stack.map((x) => `${x.name} ${x.role}`), s.analysis.architecture, ...s.analysis.keyIdeas, ...s.analysis.tradeoffsAndLimits.filter((x) => !ABSENCE.test(x.trim())), ...s.tree.slice(0, 200)].join(" "));
export const detectConcepts = (s: ProjectSession): Concept[] => { const c = analysisCorpus(s); return CONCEPTS.filter((x) => x.test(c)); };
const cleanRole = (role: string) => (/(déclarée dans|importé dans|declared in|imported in)/.test(role) ? "" : stripPathParens(role));
const sentences = (text: string) => text.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);

/** Mode A, détail demandé : réponses ancrées sur les fichiers lus (sans LLM : idées et fichiers de la fiche). */
export function localExplain(s: ProjectSession, message: string, lang: Lang): string {
  const en = lang === "en";
  const a = s.analysis;
  const tokens = tokensOf(message);
  const topics = topicsOf(message);
  const rel = (x: string) => { const n = normalizeKey(x); return tokens.some((w) => n.includes(w)) || topics.some((tp) => tp.path.test(x.toLowerCase())); };
  const ideas = [...a.keyIdeas, ...a.tradeoffsAndLimits].filter(rel);
  const files = a.inspectedFiles.filter((f) => topics.some((tp) => tp.path.test(f.toLowerCase())) || tokens.some((w) => f.toLowerCase().includes(w))).slice(0, 5);
  const parts = [`**${en ? "Short answer" : "Réponse courte"}**`, ...(ideas.length ? ideas.slice(0, 4).map((i) => `- ${i}`) : [`- ${a.architecture}`])];
  if (files.length) parts.push(`**${en ? "Files" : "Fichiers"}** : ${files.map((f) => `\`${f}\``).join(", ")}`);
  if (!ideas.length) parts.push(en ? "_No file read covers this point yet: name the module and I will load the matching files._" : "_Aucun fichier lu ne traite ce point : nomme le module et je charge les fichiers correspondants._");
  return parts.join("\n");
}

/* ---- Forme de la réponse : ce que l'étudiant veut vraiment (objectif, technologies, idées, limites, vue globale) ---- */

export type Wants = { objective: boolean; tech: boolean; improve: boolean; limits: boolean; global: boolean; concept: Concept | null; conceptObserved: boolean; focus: string | null };
const W_OBJECTIVE = /(objectif|\bbut\b|a quoi (ca )?sert|c.?est quoi (ce |le |mon )?(projet|repo)|de quoi (ca )?parle|purpose|what (is|does) (this|the|my) project)/;
const W_TECH = /(technolog|\bstack\b|\boutils?\b|framework|bibliotheque|librairie|integre|\bdependances?\b)/;
const W_IMPROVE = /(ameliore|evolution|plus d.?idees?|autres? idees?|\bidees?\b|\bpistes?\b|aller plus loin|ajouter|renforcer|faiblesses?|prochaines etapes)/;
const W_LIMITS = /(limites?|inconvenients?|points? faibles?|ce qui manque)/;
const W_GLOBAL = /(analy[sz]|architecture|comment (ca )?(marche|fonctionne)|fonctionnement|vue d.ensemble|presente\w*|explique(-moi)? (le |mon |ce )?(projet|repo|depot)|en detail|defend\w*|pitch|entretien|\boral\b|\bbrique\b|overview)/;
const W_CONCEPT_Q = /(c.?est quoi|cest quoi|c quoi|qu.?est.?ce|what is|explique|definis|how does|comment fonctionne le)/;
/** Déduit du message (et de l'intention détectée) ce qui est demandé. Sans indice : vue d'ensemble. */
export function requestWants(message: string, hint: ProjectHint | null, concepts: Concept[] = []): Wants {
  const n = normalizeKey(message);
  const focus = hint?.focusTopic ?? null;
  const improve = W_IMPROVE.test(n) || hint?.intent === "project_improvements";
  const objective = W_OBJECTIVE.test(n) || focus === "objectif";
  const tech = W_TECH.test(n) || focus === "technologies";
  const limits = W_LIMITS.test(n) || focus === "limites";
  const explicitGlobal = W_GLOBAL.test(n);
  // Un concept demandé mais absent du dépôt reste une réponse ciblée : définition générale, clairement marquée « non observé ».
  const asked = !explicitGlobal && W_CONCEPT_Q.test(n) ? CONCEPTS.find((c) => CONCEPT_ASK[c.id].test(n)) ?? null : null;
  const concept = asked;
  const conceptObserved = Boolean(asked && concepts.some((c) => c.id === asked.id));
  const any = objective || tech || improve || limits || Boolean(concept);
  return { objective, tech, improve, limits, global: explicitGlobal || !any, concept, conceptObserved, focus };
}

type TechNote = { re: RegExp; what: Bi; use: Bi; why: Bi; limit: Bi };
const TECH_NOTES: TechNote[] = [
  { re: /^next(\.js)?$/, what: b("un framework web qui réunit l'interface et le code serveur dans un seul projet", "a web framework that puts the UI and the server code in one project"), use: b("affiche les pages et expose les routes côté serveur", "renders the pages and exposes the server routes"), why: b("un seul outil pour le front et le back, avec rendu côté serveur ; l'alternative courante est un front React séparé d'une API", "one tool for front and back with server rendering; the usual alternative is a separate React front and API"), limit: b("plus cadré qu'un simple serveur, et à adapter à l'hébergement choisi", "more opinionated than a plain server, and tied to the chosen hosting") },
  { re: /^react(-dom)?$/, what: b("une bibliothèque pour construire l'interface avec des composants réutilisables", "a library to build the UI from reusable components"), use: b("compose les écrans de l'application", "composes the app screens"), why: b("écosystème très large et composants testables ; Vue ou Angular sont les alternatives", "huge ecosystem and testable components; Vue or Angular are the alternatives"), limit: b("ne gère ni routage ni données à lui seul", "does not handle routing or data on its own") },
  { re: /^typescript$/, what: b("du JavaScript avec des types, vérifiés avant l'exécution", "JavaScript with types, checked before runtime"), use: b("sécurise le code et les échanges de données entre modules", "secures the code and the data exchanged between modules"), why: b("les erreurs sont détectées à l'écriture plutôt qu'en production, face à du JavaScript pur", "errors surface while writing rather than in production, versus plain JavaScript"), limit: b("demande une étape de compilation et une discipline de typage", "adds a compile step and typing discipline") },
  { re: /supabase|^pg$|postgres/, what: b("une base de données PostgreSQL hébergée, avec authentification et règles d'accès intégrées", "a hosted PostgreSQL database with built-in authentication and access rules"), use: b("stocke les données et protège l'accès par utilisateur", "stores the data and protects access per user"), why: b("évite de bâtir soi-même la base et l'authentification ; l'alternative est de tout héberger à la main", "avoids building the database and authentication yourself; the alternative is hosting everything by hand"), limit: b("dépendance à un service externe et à ses quotas", "dependence on an external service and its quotas") },
  { re: /^zod$/, what: b("une bibliothèque qui vérifie qu'une donnée a bien la forme attendue", "a library that checks data has the expected shape"), use: b("valide les entrées et les réponses avant de les utiliser", "validates inputs and responses before using them"), why: b("une donnée invalide est rejetée tôt, au lieu de casser plus loin ; c'est la ceinture de sécurité des données qui entrent", "invalid data is rejected early instead of breaking later; it is the seatbelt for incoming data"), limit: b("ne remplace pas les contrôles de droits", "does not replace permission checks") },
  { re: /tailwind/, what: b("une boîte à outils CSS faite de petites classes utilitaires", "a CSS toolkit made of small utility classes"), use: b("style l'interface directement dans les composants", "styles the UI directly in the components"), why: b("design cohérent et rapide à écrire, sans feuilles de style séparées", "consistent design that is quick to write, without separate stylesheets"), limit: b("balisage plus chargé à lire", "markup that is heavier to read") },
  { re: /^(vitest|jest|pytest|mocha|junit)$/, what: b("un outil qui exécute des tests automatiques", "a tool that runs automated tests"), use: b("vérifie que les règles importantes fonctionnent toujours", "checks key rules still work"), why: b("une régression est vue tout de suite, pas par l'utilisateur", "a regression is seen immediately, not by the user"), limit: b("ne prouve que ce qui est testé", "only proves what is tested") },
  { re: /^(fastapi|flask|django)$/, what: b("un framework Python pour construire une API web", "a Python framework to build a web API"), use: b("expose la logique métier sous forme de routes", "exposes the business logic as routes"), why: b("démarrage rapide et écosystème Python (données, IA) à portée de main", "quick start and the Python ecosystem (data, AI) at hand"), limit: b("moins de typage de bout en bout qu'une pile TypeScript", "less end-to-end typing than a TypeScript stack") },
  { re: /^(express|@nestjs\/core|nestjs)$/, what: b("un serveur web Node.js pour écrire une API", "a Node.js web server to write an API"), use: b("reçoit les requêtes et appelle la logique métier", "receives requests and calls the business logic"), why: b("même langage que le front et très répandu", "same language as the front and widely used"), limit: b("peu de structure imposée : tout dépend de la discipline de l'équipe", "little imposed structure: it all depends on team discipline") },
  { re: /^prisma|@prisma\/client$/, what: b("un outil qui parle à la base de données avec des objets typés plutôt que du SQL brut", "a tool that talks to the database with typed objects instead of raw SQL"), use: b("lit et écrit les données du projet", "reads and writes the project data"), why: b("moins d'erreurs de requêtes et un schéma versionné", "fewer query mistakes and a versioned schema"), limit: b("masque le SQL, parfois moins fin pour les requêtes complexes", "hides the SQL, sometimes less precise for complex queries") },
  { re: /^(pandas|numpy|scikit-learn|sklearn)$/, what: b("des bibliothèques Python pour manipuler et analyser des données", "Python libraries to manipulate and analyse data"), use: b("prépare et analyse les données", "prepares and analyses the data"), why: b("standard de fait en data, très documenté", "de facto standard in data, well documented"), limit: b("vite limité en mémoire sur de très gros volumes", "quickly memory-bound on very large volumes") },
];
const techNoteFor = (name: string) => TECH_NOTES.find((t) => t.re.test(name.toLowerCase().trim()));
/** Technologie : c'est quoi, à quoi elle sert ICI, pourquoi ce choix et sa limite (rôle observé dans la fiche, sinon rôle usuel). */
function techBullet(x: { name: string; role: string }, lang: Lang): string | null {
  const note = techNoteFor(x.name);
  if (!note) return null;
  const L = (v: Bi) => v[lang];
  const observed = cleanRole(x.role);
  const en = lang === "en";
  return `- **${x.name}** : ${en ? "it is" : "c'est"} ${L(note.what)}. ${en ? "Role here" : "Rôle ici"} : ${observed || L(note.use)}. ${en ? "Why" : "Pourquoi"} : ${L(note.why)}. ${en ? "Trade-off" : "Compromis"} : ${L(note.limit)}.`;
}
const techBullets = (s: ProjectSession, lang: Lang, max = 5): string[] => s.analysis.stack.map((x) => techBullet(x, lang)).filter((x): x is string => Boolean(x)).slice(0, max);

/** Objectif du projet : présentation du README si lue, sinon début de l'architecture, sinon aveu honnête. */
function objectiveText(s: ProjectSession, lang: Lang): { text: string; known: boolean } {
  const en = lang === "en";
  const a = s.analysis;
  const pres = a.keyIdeas.find((i) => /^(Présentation du projet|Project presentation)\s*:/.test(i));
  const fromReadme = pres ? stripPathParens(pres.replace(/^[^:]+:\s*/, "")).trim() : "";
  const arch = a.architecture.startsWith("Dossiers principaux") || a.architecture.startsWith("Main folders") ? "" : sentences(stripCodeAndPaths(a.architecture)).slice(0, 2).join(" ");
  const text = [fromReadme && (en ? `The project presents itself as: ${fromReadme.replace(/[.]$/, "")}.` : `Le projet se présente ainsi : ${fromReadme.replace(/[.]$/, "")}.`), arch].filter(Boolean).join(" ");
  if (text) return { text, known: true };
  const tech = a.stack.slice(0, 4).map((x) => x.name).join(", ");
  return { text: en ? `The exact goal is not stated in what I read (no usable README presentation).${tech ? ` What I can see: it is built with ${tech}.` : ""}` : `L'objectif exact n'est pas énoncé dans ce que j'ai lu (pas de présentation exploitable dans le README).${tech ? ` Ce que je vois : le projet est construit avec ${tech}.` : ""}`, known: false };
}
const FLOW_FR = "Question → Récupération des données → Modèle (cascade de fournisseurs) → Vérification → Réponse";
const FLOW_EN = "Question → Data retrieval → Model (provider cascade) → Verification → Answer";

type Idea = { title: Bi; why: Bi; jury: Bi; how: Bi; observed: string | null };
/** 3 à 4 évolutions reliées à de vrais manques observés ; complétées, si besoin, par des bonnes pratiques explicitement étiquetées. */
export function localImprovements(s: ProjectSession, lang: Lang): string[] {
  const en = lang === "en";
  const a = s.analysis;
  const limits = a.tradeoffsAndLimits.map((x) => stripPathParens(x)).filter(Boolean);
  const has = (re: RegExp) => limits.find((l) => re.test(l));
  const concepts = new Set(detectConcepts(s).map((c) => c.id));
  const ideas: Idea[] = [];
  const noTests = has(/test/i);
  const noCi = has(/(CI|workflows)/);
  const noReadme = has(/README/i);
  if (noTests) ideas.push({ observed: noTests, title: b("Tests automatisés sur les règles clés", "Automated tests on the key rules"), why: b("les règles importantes ne sont protégées par rien lors d'un changement", "nothing protects the key rules during a change"), jury: b("un jury veut la preuve que ça marche et que ça continue de marcher", "a jury wants proof it works and keeps working"), how: b("commencer par 5 à 10 cas qui couvrent le cœur métier, puis les lancer à chaque modification", "start with 5 to 10 cases covering the core logic, then run them on every change") });
  if (noCi) ideas.push({ observed: noCi, title: b("Intégration continue", "Continuous integration"), why: b("rien ne vérifie automatiquement le code à chaque modification", "nothing automatically checks the code on each change"), jury: b("montre une démarche d'ingénieur, pas seulement un code qui tourne chez soi", "shows an engineering approach, not just code that runs on your machine"), how: b("une chaîne qui lance les tests et la vérification de types à chaque envoi de code", "a pipeline that runs tests and type checks on every push") });
  if (noReadme) ideas.push({ observed: noReadme, title: b("Documentation d'entrée (README)", "Entry documentation (README)"), why: b("sans présentation, le projet est difficile à comprendre en quelques minutes", "without a presentation the project is hard to grasp in minutes"), jury: b("c'est la première chose qu'un recruteur ouvre", "it is the first thing a recruiter opens"), how: b("problème, schéma du flux, installation et une capture ou démo", "problem, flow diagram, setup and a screenshot or demo") });
  const general: Idea[] = [];
  if (concepts.has("rag")) general.push({ observed: null, title: b("Mesurer la qualité des réponses", "Measure answer quality"), why: b("sans mesure, impossible de prouver que le RAG limite les hallucinations", "without measurement, you cannot prove RAG limits hallucinations"), jury: b("un chiffre (taux de réponses fidèles) vaut mieux que « ça marche bien »", "a number (faithful-answer rate) beats “it works well”"), how: b("constituer ~30 questions de référence et noter la fidélité de chaque réponse", "build ~30 reference questions and score each answer's faithfulness") });
  if (concepts.has("cascade") || concepts.has("tokens")) general.push({ observed: null, title: b("Observabilité des fournisseurs de LLM", "LLM provider observability"), why: b("savoir quel fournisseur répond, à quelle vitesse et pourquoi un repli a lieu", "know which provider answers, how fast, and why a fallback happens"), jury: b("montre que la robustesse est mesurée, pas supposée", "shows robustness is measured, not assumed"), how: b("journaliser latence, erreurs et motif de repli, puis les afficher dans un petit tableau", "log latency, errors and fallback reason, then show them on a small dashboard") });
  if (concepts.has("rls") || concepts.has("auth")) general.push({ observed: null, title: b("Tests d'accès entre rôles", "Cross-role access tests"), why: b("vérifier qu'un utilisateur ne voit jamais les données d'un autre", "check one user never sees another's data"), jury: b("la sécurité démontrée par un test convainc plus qu'une explication", "security demonstrated by a test convinces more than an explanation"), how: b("écrire des scénarios « utilisateur A essaie de lire B » et vérifier le refus", "write “user A tries to read B” scenarios and check the refusal") });
  if (!concepts.has("docker")) general.push({ observed: null, title: b("Démo reproductible", "Reproducible demo"), why: b("lancer le projet doit tenir en une commande", "running the project should take one command"), jury: b("une démo qui démarre du premier coup rassure", "a demo that starts first time reassures"), how: b("conteneuriser ou scripter l'installation, et documenter la commande", "containerise or script the setup, and document the command") });
  general.push({ observed: null, title: b("Limites et métriques assumées", "Stated limits and metrics"), why: b("afficher ce que le projet ne fait pas et ce qu'il mesure", "state what the project does not do and what it measures"), jury: b("un jury respecte une limite assumée plus qu'un défaut caché", "a jury respects a stated limit more than a hidden flaw"), how: b("une section « limites » courte et 2 à 3 métriques (latence, couverture, taux d'erreur)", "a short “limits” section and 2 to 3 metrics (latency, coverage, error rate)") });
  const picked = [...ideas, ...general].slice(0, 4);
  return picked.map((i) => {
    const tag = i.observed ? (en ? `observed: ${i.observed.replace(/[.]$/, "")}` : `constat dans le dépôt : ${i.observed.replace(/[.]$/, "")}`) : (en ? "general good practice, not observed in the repository" : "bonne pratique générale, non observée dans le dépôt");
    return `- **${i.title[lang]}** (${tag}). ${en ? "Impact" : "Impact"} : ${i.why[lang]}. ${en ? "Why a jury cares" : "Pourquoi c'est fort devant un jury"} : ${i.jury[lang]}. ${en ? "How" : "Comment"} : ${i.how[lang]}.`;
  });
}

/** Réponse locale ciblée ou composée (objectif, technologies, idées, limites, concept) ; null => vue d'ensemble. */
function localFocused(s: ProjectSession, w: Wants, lang: Lang): string {
  const en = lang === "en";
  const L = (x: Bi) => x[lang];
  const concepts = detectConcepts(s);
  const parts: { heading: string; lines: string[] }[] = [];
  if (w.objective) {
    const o = objectiveText(s, lang);
    const flow = concepts.some((c) => c.id === "rag" || c.id === "cascade") ? [`\`${en ? FLOW_EN : FLOW_FR}\``] : [];
    const seen = s.analysis.keyIdeas.filter((i) => !isObserved(i) && !/^(Présentation du projet|Project presentation)/.test(i)).map((i) => stripPathParens(i)).find((i) => i && !hasPathLike(i));
    const example = seen ? [`${en ? "Concrete example observed" : "Exemple concret observé"} : ${seen.replace(/[.]$/, "")}.`] : concepts[0] ? [`${en ? "Concrete example" : "Exemple concret"} : ${L(concepts[0].why)}`] : [];
    parts.push({ heading: en ? "The goal" : "L'objectif", lines: [o.text, ...flow, ...example] });
  }
  if (w.concept) {
    parts.push(w.conceptObserved
      ? { heading: en ? "In this project" : "Dans ce projet", lines: [L(w.concept.gloss), L(w.concept.why), `${en ? "Question to master" : "Question à maîtriser"} : ${L(w.concept.question)}`] }
      : { heading: en ? "Not observed in this project" : "Non observé dans ce projet", lines: [en ? "I do not see this in what I read, so I will not present it as part of the project. General definition only:" : "Je ne le vois pas dans ce que j'ai lu : je ne le présente donc pas comme faisant partie du projet. Définition générale seulement :", L(w.concept.gloss)] });
  }
  if (w.tech) {
    const bullets = techBullets(s, lang);
    const conceptBullets = concepts.slice(0, 3).map((c) => `- ${L(c.gloss)} ${L(c.why)}`);
    const rest = s.analysis.stack.filter((x) => !techNoteFor(x.name)).slice(0, 4).map((x) => x.name);
    parts.push({ heading: en ? "The technologies and their role" : "Les technologies et leur rôle", lines: [...bullets, ...conceptBullets, ...(rest.length ? [en ? `- Also present (no detail read): ${rest.join(", ")}.` : `- Aussi présentes (sans détail lu) : ${rest.join(", ")}.`] : []), ...(!bullets.length && !conceptBullets.length && !rest.length ? [en ? "- No technology was identified in what I read." : "- Aucune technologie n'a pu être identifiée dans ce que j'ai lu."] : [])] });
  }
  if (w.limits && !w.improve) {
    const limits = s.analysis.tradeoffsAndLimits.map((x) => stripPathParens(x)).filter((x) => x && !hasPathLike(x));
    parts.push({ heading: en ? "Limits" : "Limites", lines: limits.length ? limits.map((x) => `- ${x}`) : [en ? "- No limit is visible in what I read; I will not invent one." : "- Aucune limite visible dans ce que j'ai lu ; je n'en invente pas."] });
  }
  if (w.improve) parts.push({ heading: en ? "Concrete improvement ideas" : "Pistes d'amélioration concrètes", lines: localImprovements(s, lang) });
  const follow = en ? "_Next step: want me to simulate a jury question on this point?_" : "_Suite possible : je simule une question de jury sur ce point ?_";
  // Un seul sujet : réponse directe et fluide, sans titres ; plusieurs : un titre par sujet.
  if (parts.length === 1) return [...parts[0].lines, follow].join("\n");
  return [...parts.flatMap((p) => [`### ${p.heading}`, ...p.lines]), follow].join("\n");
}

/**
 * Mode A par défaut (« vue d'ensemble entretien ») sans LLM : idée et flux, briques et pourquoi, résumé oral.
 * Aucune mention de fichier ou de code ; les concepts (RAG, cascade LLM, tokens...) ne sont expliqués que s'ils sont observés.
 * Question ciblée (objectif, technologies, un concept) ou demande d'idées : réponse directe, adaptée, sans pavé.
 */
export function localOverview(s: ProjectSession, message: string, lang: Lang, hint: ProjectHint | null = null): string {
  const w = requestWants(message, hint, detectConcepts(s));
  if (!w.global) return localFocused(s, w, lang);
  const en = lang === "en";
  const a = s.analysis;
  const L = (x: Bi) => x[lang];
  const concepts = detectConcepts(s);
  const n = normalizeKey(message);
  // Concepts cités dans la question d'abord (ex. « pourquoi 4 API de LLM »), puis les autres (ordre d'origine conservé).
  const ordered = concepts.map((c, i) => ({ c, i, hit: CONCEPT_ASK[c.id].test(n) })).sort((x, y) => Number(y.hit) - Number(x.hit) || x.i - y.i).map((x) => x.c);
  const tech = a.stack.slice(0, 5).map((x) => x.name);
  const title = s.source === "github" ? s.repo.split("/")[1] : en ? "this project" : "ce projet";
  const arch = a.architecture.startsWith("Dossiers principaux") || a.architecture.startsWith("Main folders") ? "" : sentences(stripCodeAndPaths(a.architecture)).slice(0, 3).join(" ");
  const flow = arch || (en ? `The project ${title} relies on ${tech.join(", ") || "the technologies detected"}; its exact data flow is not visible in what was read.` : `Le projet ${title} s'appuie sur ${tech.join(", ") || "les technologies détectées"} ; son flux de données exact n'apparaît pas dans ce qui a été lu.`);
  const bricks = [
    ...ordered.slice(0, 4).map((c) => `- ${L(c.gloss)} ${L(c.why)}`),
    ...techBullets(s, lang, 3),
    ...a.stack.filter((x) => !techNoteFor(x.name)).slice(0, 4).map((x) => { const r = cleanRole(x.role); return r ? `- **${x.name}** : ${r}` : null; }).filter((x): x is string => Boolean(x)),
    ...a.keyIdeas.filter((i) => !isObserved(i)).map((i) => stripPathParens(i)).filter((i) => i && !hasPathLike(i)).slice(0, 2).map((i) => `- ${i}`),
  ].slice(0, 8);
  // Limites et pistes : seulement si pertinent ou demandé.
  const improvement = w.limits || w.improve
    ? [`### ${en ? "Limits and concrete improvement ideas" : "Limites et pistes d'amélioration concrètes"}`, ...localImprovements(s, lang)]
    : [];
  if (!bricks.length && tech.length) bricks.push(en ? `- Main technologies: ${tech.join(", ")}.` : `- Technologies principales : ${tech.join(", ")}.`);
  const limit = a.tradeoffsAndLimits.map((x) => stripPathParens(x)).find((x) => x && !hasPathLike(x));
  const oral = en
    ? `“My project ${title} ${tech.length ? `is built on ${tech.slice(0, 3).join(", ")}` : "has a clear architecture"}. ${ordered.slice(0, 3).map((c) => `${L(c.why)} `).join("")}${limit ? `Its main limit: ${limit.replace(/[.]$/, "")}.` : "I know its limits and how I would improve it."}”`
    : `« Mon projet ${title} ${tech.length ? `repose sur ${tech.slice(0, 3).join(", ")}` : "a une architecture claire"}. ${ordered.slice(0, 3).map((c) => `${L(c.why)} `).join("")}${limit ? `Sa limite principale : ${limit.replace(/[.]$/, "")}.` : "J'en connais les limites et comment je l'améliorerais."} »`;
  return [
    `### ${en ? "Overview" : "Vue d'ensemble"}`, flow,
    `### ${en ? "Key building blocks and why" : "Les briques clés et le pourquoi"}`, ...bricks,
    ...improvement,
    `### ${en ? "Interview-ready version (30–45 seconds)" : "Version prête pour l'entretien (30–45 secondes)"}`, oral,
    en ? "_Want the technical detail? Ask “which file handles this?” or “show me the code”._" : "_Tu veux le détail technique ? Demande « quel fichier gère ça ? » ou « montre-moi le code »._",
  ].join("\n");
}
const isObserved = (x: string) => x.startsWith(OBSERVED_FR) || x.startsWith(OBSERVED_EN);
const hasPathLike = (x: string) => stripCodeAndPaths(x) !== x.trim();

/** Forme voulue, injectée dans le prompt : ciblée, globale, améliorations (ou une combinaison). */
export function requestKind(w: Wants): string {
  const kinds = [w.objective && "ciblée (objectif)", w.concept && `ciblée (concept : ${w.concept.id})`, w.tech && "ciblée (technologies)", w.limits && "limites", w.improve && "améliorations"].filter((x): x is string => Boolean(x));
  if (w.global && !kinds.length) return "globale";
  return `${kinds.join(" + ")}${w.global ? " + globale" : ""}${w.focus ? ` ; SUJET : ${w.focus}` : ""}`;
}

async function explainReply(s: ProjectSession, extra: FileExcerpt[], message: string, history: ChatTurn[], lang: Lang, deps: LlmDeps, detail: boolean, hint: ProjectHint | null = null): Promise<{ text: string; engine: "local" | ProviderId; reason?: string }> {
  const env = deps.env ?? process.env;
  const sink: ProviderAttempt[] = [];
  let reason: string | undefined;
  if (extractionEnabled(env)) {
    const kind = detail ? "" : `\nTYPE_DE_DEMANDE : ${requestKind(requestWants(message, hint, detectConcepts(s)))}`;
    const system = `${detail ? PROJECT_COACH_DETAIL_PROMPT : PROJECT_COACH_PROMPT}\nRéponds uniquement en ${lang === "en" ? "anglais" : "français"}.\n${projectContext(s, extra)}${kind}`;
    const turns: ChatTurn[] = [...history.map((m) => ({ role: m.role, content: m.content })), { role: "user", content: message }];
    const r = await callText(system, turns, { ...deps, maxTokens: detail ? 1500 : 1100, temperature: 0.3, timeoutMs: deps.timeoutMs ?? MENTOR_TIMEOUT_MS, deadlineMs: deps.deadlineMs ?? LLM_BUDGET.generationDeadlineMs, skipPaused: deps.skipPaused ?? true, attemptsSink: sink }).catch(() => null);
    if (r) {
      // Vue d'ensemble : aucun fichier ni code ne passe, même si le modèle en produit. Détail : chemins inconnus retirés.
      const text = detail ? stripUnknownFileClaims(r.text, knownPaths(s, extra)).text : stripCodeAndPaths(r.text);
      if (text.trim().length > 40) return { text, engine: r.provider };
      reason = "réponse du modèle trop courte après nettoyage (fichiers / code retirés)";
    } else reason = whyLocal(env, sink);
    console.warn(`[assistant] explication projet : repli local (${reason})`);
  }
  return { text: detail ? localExplain(s, message, lang) : localOverview(s, message, lang, hint), engine: "local", reason };
}

/* ---- Mode B : simulation d'entretien technique (compréhension, architecture, concepts) ---- */

/** Questions locales, dans l'ordre : flux de bout en bout, concepts observés, choix technologiques, idées clés et limites. Sans noms de fichiers. */
export function projectQuestions(s: ProjectSession, lang: Lang): string[] {
  const en = lang === "en";
  const a = s.analysis;
  const out: string[] = [en ? "Describe the path of one request from end to end in your project. Which building block is the most critical, and why?" : "Décris le trajet d'une requête de bout en bout dans ton projet. Quelle brique est la plus critique, et pourquoi ?"];
  out.push(...detectConcepts(s).map((c) => c.question[lang]));
  for (const tech of a.stack.slice(0, 4)) out.push(en ? `Why ${tech.name} rather than an alternative, and what would break if you removed it?` : `Pourquoi ${tech.name} plutôt qu'une alternative, et que casserait son retrait ?`);
  for (const idea of a.keyIdeas.filter((i) => !isObserved(i)).slice(0, 3)) { const i = stripPathParens(idea); if (i && !hasPathLike(i)) out.push(en ? `One of your key choices: “${i}”. Why this choice, and which alternative did you rule out?` : `Un de tes choix clés : « ${i} ». Pourquoi celui-ci, et quelle alternative as-tu écartée ?`); }
  for (const limit of a.tradeoffsAndLimits.slice(0, 3)) { const l = stripPathParens(limit); if (l && !hasPathLike(l)) out.push(en ? `Observable limit: “${l}”. How would you fix it, and at what cost?` : `Limite observable : « ${l} ». Comment la corrigerais-tu, et quel en serait le coût ?`); }
  return [...new Set(out)];
}
/** Évaluation locale d'une réponse : éléments réels du projet cités, justification, mesure, alternative/limite, développement. */
export function evaluateProjectAnswer(answer: string, s: ProjectSession, lang: Lang): { solid: string[]; missing: string[] } {
  const en = lang === "en";
  const n = normalizeKey(answer);
  const anchors = [...s.analysis.stack.map((x) => x.name.toLowerCase()), ...s.analysis.inspectedFiles.map((f) => (f.split("/").at(-1) ?? "").replace(/\.[^.]+$/, "").toLowerCase())].filter((x) => x.length >= 3);
  const words = n.split(/\s+/).filter(Boolean).length;
  const checks: [boolean, string, string][] = [
    [anchors.some((x) => n.includes(x)), en ? "relies on a real element of your project" : "s'appuie sur un élément réel de ton projet", en ? "name the component or tool actually involved" : "nommer le composant ou l'outil réellement concerné"],
    [/(parce que|car |plutot que|au lieu de|because|instead|rather than)/.test(n), en ? "justifies the choice" : "justifie le choix", en ? "a justification (why, against which alternative)" : "une justification (pourquoi, face à quelle alternative)"],
    [/(compromis|limite|inconvenient|alternative|trade.?off|limit|downside|risque|risk)/.test(n), en ? "states a limit or an alternative" : "nomme une limite ou une alternative", en ? "the limit or the alternative you considered" : "la limite ou l'alternative envisagée"],
    [/\d/.test(n) || /(latence|latency|precision|ms\b|%)/.test(n), en ? "gives a measurable element" : "donne un élément mesurable", en ? "a number or metric (latency, volume, coverage)" : "un chiffre ou une métrique (latence, volume, couverture)"],
    [words >= 30, en ? "developed answer" : "réponse développée", en ? "a more developed answer (context, action, result)" : "une réponse plus développée (contexte, action, résultat)"],
  ];
  return { solid: checks.filter((c) => c[0]).map((c) => c[1]), missing: checks.filter((c) => !c[0]).map((c) => c[2]) };
}

const projectInterviewTitle = (s: ProjectSession, lang: Lang, n: number) => `${INTERVIEW_TITLE[lang]} · ${s.repo} · question ${n}`;
const QUESTION_LINE = /^.*(?:Question suivante|Next question)\s*:.*$/im;

export function localInterview(s: ProjectSession, message: string, lang: Lang, n: number, answering: boolean): { summary: string; body: string } {
  const en = lang === "en";
  const qs = projectQuestions(s, lang);
  const question = qs[(n - 1) % qs.length];
  const parts: string[] = [];
  if (answering) {
    const e = evaluateProjectAnswer(message, s, lang);
    parts.push(`### ${en ? "Strengths" : "Points forts"}`, ...(e.solid.length ? e.solid.map((x) => `- ✓ ${x}`) : [en ? "- ✓ You answered; now make it more precise." : "- ✓ Tu as répondu ; il faut maintenant être plus précis."]));
    parts.push(`### ${en ? "What is missing" : "Ce qui manque"}`, ...(e.missing.length ? e.missing.map((x) => `- ✗ ${en ? "Missing" : "Manque"} : ${x}`) : [en ? "- ✗ Nothing major: push further on limits and metrics." : "- ✗ Rien d'essentiel : va plus loin sur les limites et les mesures."]));
    parts.push(`### ${en ? "Engineer-level rewording" : "Reformulation niveau ingénieur"}`, en ? "“I chose X over Y because [constraint]; the trade-off is [cost], acceptable because [number or need]; if it grew, I would do Z.”" : "« J'ai choisi X plutôt que Y parce que [contrainte] ; le compromis est [coût], acceptable car [chiffre ou besoin] ; si le volume augmentait, je ferais Z. »");
  } else {
    parts.push(en ? `I play a demanding Tech Lead on **${s.repo}**. One question at a time; type “stop” to end.` : `Je joue un Tech Lead exigeant sur **${s.repo}**. Une question à la fois ; écris « stop » pour terminer.`);
  }
  parts.push(`### ${en ? "Next question" : "Question suivante"}`, `${en ? "Next question" : "Question suivante"} : ${question}`);
  return { summary: question, body: parts.join("\n") };
}

async function interviewReply(s: ProjectSession, message: string, history: ChatTurn[], lang: Lang, answering: boolean, deps: LlmDeps): Promise<{ answer: AgentAnswer; engine: "local" | ProviderId; reason?: string }> {
  const en = lang === "en";
  const n = answering ? lastInterviewQuestion(history) + 1 : 1;
  const title = projectInterviewTitle(s, lang, n);
  const env = deps.env ?? process.env;
  const sink: ProviderAttempt[] = [];
  let reason: string | undefined;
  if (extractionEnabled(env)) {
    const state = answering ? "L'étudiant vient de répondre à la question précédente : évalue sa réponse, puis pose la suivante." : "Début de l'entretien : aucune évaluation, pose la première question.";
    const system = `${PROJECT_INTERVIEW_PROMPT}\nRéponds uniquement en ${en ? "anglais" : "français"}.\nÉTAT : ${state} Question numéro ${n}.\n${projectContext(s, [])}`;
    const turns: ChatTurn[] = [...history.map((m) => ({ role: m.role, content: m.content })), { role: "user", content: message }];
    const r = await callText(system, turns, { ...deps, maxTokens: 1100, temperature: 0.4, timeoutMs: deps.timeoutMs ?? MENTOR_TIMEOUT_MS, deadlineMs: deps.deadlineMs ?? LLM_BUDGET.generationDeadlineMs, skipPaused: deps.skipPaused ?? true, attemptsSink: sink }).catch(() => null);
    if (!r) reason = whyLocal(env, sink);
    if (r) {
      const m = QUESTION_LINE.exec(r.text);
      // Une seule question : tout ce qui suit la première ligne « Question suivante : » est retiré.
      const cut = m ? r.text.slice(0, m.index + m[0].length) : "";
      // Questions de compréhension : aucun chemin ni code (la ligne de question est réécrite, le reste filtré).
      const text = cut.split("\n").map((l) => (QUESTION_LINE.test(l) ? questionWithoutPaths(l, lang) : l)).join("\n");
      const text2 = text.replace(/```[\s\S]*?```/g, "").split("\n").filter((l) => QUESTION_LINE.test(l) || stripCodeAndPaths(l) === l.trim() || !l.trim()).join("\n").trim();
      const q = [...text2.matchAll(/(?:Question suivante|Next question)\s*:\s*(.+)/gi)].at(-1)?.[1]?.trim();
      if (q) return { engine: r.provider, answer: { title, summary: q, sections: [], actions: [], body: text2 } };
      reason = "réponse du modèle sans « Question suivante : » exploitable";
    }
    console.warn(`[assistant] entretien projet : repli local (${reason})`);
  }
  const l = localInterview(s, message, lang, n, answering);
  return { engine: "local", answer: { title, summary: l.summary, sections: [], actions: [], body: l.body }, reason };
}

/* ---- Tour de conversation sur un projet ---- */

/**
 * Un tour « projet » : inspecte si nécessaire (URL, lien du profil, contenu collé), puis réutilise la fiche en session.
 * - analyze : fiche d'analyse ; explain : réponse ancrée sur le dépôt ; interview : une question, évaluation, question suivante.
 * Les erreurs GitHub (404, privé, rate limit) deviennent une réponse claire, la session précédente est conservée.
 */
export async function projectTurn(q: ProjectQuery, deps: ProjectDeps = {}): Promise<ProjectReply> {
  const { lang, mode } = q;
  const en = lang === "en";
  const now = deps.now ?? (() => performance.now());
  const traces: ProjectTrace[] = [];
  let session = q.session;
  let extra: FileExcerpt[] = [];
  let engine: ProjectReply["engine"] = "local";
  const stop = (title: string, summary: string): ProjectReply => ({ answer: { title, summary, sections: [], actions: [] }, engine: "local", session: q.session, traces, mode });
  const record = (o: InspectOutcome) => {
    session = o.session; extra = o.excerpts; engine = o.engine;
    const how = o.engine === "local" ? (en ? "local analysis" : "analyse locale") : (en ? `analysed by ${o.engine}` : `analysé par ${o.engine}`);
    traces.push({ label: inspectionLabel(o.session.repo, o.filesRead, lang), ms: o.ms, ok: true, detail: `${filesLabel(o.filesRead, lang)} · ${how} · ${o.ms} ms` });
  };
  const inspect = async (ref: RepoRef): Promise<ProjectReply | null> => {
    if (deps.allowFetch && !deps.allowFetch()) return stop(en ? "Too many inspections" : "Trop d'inspections", en ? "Too many repository inspections in a short time: retry in a few minutes." : "Trop d'inspections de dépôts en peu de temps : réessaie dans quelques minutes.");
    const t0 = now();
    try { record(await inspectRepo(ref, q.message, lang, deps)); return null; } catch (e) {
      traces.push({ label: `${en ? "GitHub inspection" : "Inspection GitHub"} · ${repoName(ref)}`, ms: Math.round(now() - t0), ok: false });
      return stop(en ? "Inspection failed" : "Inspection impossible", describeInspectorError(e, lang));
    }
  };

  // Nom de projet sans URL : projets du profil (source_url) d'abord, sinon dépôts publics du compte GitHub.
  let ref = q.ref;
  if (!ref && !q.pasted && q.projectName && !(session && nameMatchesRepo(q.projectName, session.repo))) {
    const t0 = now();
    const [urls, profileUser] = await Promise.all([deps.profileUrls?.().catch(() => [] as string[]) ?? [], deps.githubUsername?.().catch(() => null) ?? null]);
    const res = await resolveRepoByName(q.projectName, { profileUrls: urls, username: usernameFromText(q.message) ?? profileUser }, deps);
    const ms = Math.round(now() - t0);
    if (!res.ok) {
      traces.push({ label: `${en ? "Repository lookup" : "Recherche du dépôt"} · ${q.projectName}`, ms, ok: false, detail: res.reason });
      return stop(en ? "Which repository?" : "Quel dépôt ?", repoNotResolved(q.projectName, res, lang));
    }
    ref = res.ref;
    traces.push({ label: `${en ? "Repository lookup" : "Recherche du dépôt"} · ${q.projectName} → ${repoName(res.ref)}`, ms, ok: true, detail: res.via === "profile" ? (en ? "found in your profile projects" : "trouvé dans les projets de ton profil") : (en ? "found in your public GitHub repositories" : "trouvé dans tes dépôts GitHub publics") });
  }
  const sameAsSession = Boolean(ref && session && repoName(ref).toLowerCase() === session.repo.toLowerCase());
  if (q.pasted && mode === "explain" && session?.source === "pasted") {
    extra = [{ path: PASTED_REPO, ...truncateText(redactSecrets(q.pasted.text), 8000) }];
  } else if (q.pasted) {
    try { record(await inspectPasted(q.pasted, q.message, lang, deps)); } catch (e) { return stop(en ? "Analysis failed" : "Analyse impossible", describeInspectorError(e, lang)); }
  } else if (ref && !sameAsSession) {
    const failed = await inspect(ref);
    if (failed) return failed;
  } else if (!session) {
    const urls = await deps.profileUrls?.().catch(() => [] as string[]) ?? [];
    const fromProfile = repoFromUrls(urls);
    if (!fromProfile) {
      return stop(en ? "Which repository?" : "Quel dépôt ?", en
        ? "Send me the repository URL (https://github.com/owner/repo or owner/repo), add a GitHub link to a project in your profile, or paste your code or file tree here."
        : "Envoie-moi l'URL du dépôt (https://github.com/owner/repo ou owner/repo), ajoute un lien GitHub à un projet de ton profil, ou colle ton code ou ton arborescence ici.");
    }
    const failed = await inspect(fromProfile);
    if (failed) return failed;
  } else if (mode === "explain" && session.source === "github") {
    // Contexte déjà en session : charge d'autres fichiers du même dépôt seulement si la question vise un autre module.
    const more = await loadMoreFiles(session, q.message, deps).catch(() => null);
    if (more?.excerpts.length) {
      session = more.session;
      extra = more.excerpts;
      traces.push({ label: inspectionLabel(session.repo, more.excerpts.length, lang), ms: more.ms, ok: true });
    }
  }
  if (!session) return stop(en ? "Which repository?" : "Quel dépôt ?", en ? "No project in memory yet." : "Aucun projet en mémoire pour l'instant.");

  if (mode === "analyze") {
    const a = session.analysis;
    const summary = en ? `${a.inspectedFiles.length} file(s) read. Stack: ${a.stack.slice(0, 5).map((x) => x.name).join(", ") || "n/a"}.` : `${a.inspectedFiles.length} fichier(s) lu(s). Stack : ${a.stack.slice(0, 5).map((x) => x.name).join(", ") || "n/d"}.`;
    return { answer: { title: `${en ? "Analysis" : "Analyse"} · ${session.repo}`, summary, sections: [], actions: [], body: analysisMarkdown(session, lang) }, engine, session, traces, mode };
  }
  if (mode === "interview") {
    const r = await interviewReply(session, q.message, q.history, lang, q.answering, deps);
    return { answer: r.answer, engine: r.engine === "local" ? engine : r.engine, session, traces, mode, fallbackReason: r.engine === "local" ? r.reason ?? null : null };
  }
  const r = await explainReply(session, extra, q.message, q.history, lang, deps, wantsCodeDetail(q.message) || Boolean(q.hint?.wantsCodeDetail), q.hint ?? null);
  // Résumé : première phrase de contenu (les titres « ### » sont ignorés).
  const first = r.text.split("\n").filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/^[#*\-\s]+|\*\*/g, "").trim()).find((l) => l.length > 15) ?? "";
  return { answer: { title: `${en ? "Project" : "Projet"} · ${session.repo}`, summary: first.slice(0, 240), sections: [], actions: [], body: r.text }, engine: r.engine === "local" ? engine : r.engine, session, traces, mode, fallbackReason: r.engine === "local" ? r.reason ?? null : null };
}