/**
 * Recommandations ciblées sur le poste PFE visé (phase 14). Pur et déterministe.
 * Correspondance souple offre <-> poste : domaine, titre, compétences et tâches, avec repli sur les offres
 * les plus proches puis sur tout le marché. Les impacts sont calculés avec le vrai moteur de score.
 */
import { normalizeKey } from "./import/normalize";
import {
  buildMarketRecommendations, impactOnOffers, isRising, marketDemand, marketTrends, tierOf, trendCoverage,
  type CertRecommendation, type MarketOffer, type ProjectIdea, type SkillDemand, type TrendCoverage, type TrendItem,
} from "./market";
import type { Candidate, ScoringConfig } from "./scoring/types";
import type { CatalogCert, Hypothesis } from "./whatif";
import { ROLE_LABELS, type RoleId } from "./roles-catalog";

export { ROLE_IDS, ROLE_LABELS, isRoleId, type RoleId } from "./roles-catalog";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/** Alternatives en mots entiers (pas de « ai » dans « j'ai », pas de « ia » dans « via »). */
const words = (alts: string[]) => alts.map((a) => `(?<![a-z0-9'])${esc(a)}(?![a-z0-9])`).join("|");

type Bi = { fr: string; en: string };
type RoleDef = {
  id: RoleId; domains: string[]; synonyms: string; skills: string; tasks: string[];
  project: { fr: { title: string; scope: string }; en: { title: string; scope: string } };
  roadmap: { fr: string[]; en: string[] };
};

const DEFS: Record<RoleId, RoleDef> = {
  mobile: {
    id: "mobile", domains: ["software_development"], tasks: ["develop_code", "test_qa", "design_architecture"],
    synonyms: words(["mobile", "android", "ios", "flutter", "react native", "kotlin", "swift", "application mobile", "app mobile", "mobile app", "developpeur mobile", "mobile developer"]),
    skills: words(["flutter", "dart", "kotlin", "swift", "android", "ios", "react native", "firebase"]),
    project: {
      fr: { title: "Application mobile publiée", scope: "Application multiplateforme avec authentification, API distante, mode hors ligne, tests et publication (APK ou TestFlight)." },
      en: { title: "Published mobile app", scope: "Cross-platform app with authentication, remote API, offline mode, tests and a release build (APK or TestFlight)." },
    },
    roadmap: {
      fr: ["Maîtriser un framework (Flutter/Dart ou Kotlin) et la gestion d'état.", "Consommer une API REST, gérer l'authentification et le stockage local.", "Écrire des tests (unitaires et widgets) et automatiser le build (CI).", "Soigner l'UX : accessibilité, performances, publication sur un store."],
      en: ["Master one framework (Flutter/Dart or Kotlin) and state management.", "Consume a REST API, handle authentication and local storage.", "Write tests (unit and widget) and automate builds (CI).", "Polish UX: accessibility, performance, store release."],
    },
  },
  cybersecurity: {
    id: "cybersecurity", domains: ["cybersecurity", "networks_telecom"], tasks: ["analyze_security", "configure_networks", "administer_systems"],
    synonyms: words(["cyber", "cybersecurite", "cybersecurity", "securite", "security", "soc", "pentest", "pentesting", "ethical hacking", "hacking", "forensic", "forensics", "reseau", "reseaux", "network", "networks", "infosec", "grc", "iso 27001", "red team", "blue team"]),
    skills: words(["linux", "python", "wireshark", "security", "network", "kali", "siem", "splunk", "nmap"]),
    project: {
      fr: { title: "Audit et durcissement d'une application", scope: "Analyse de vulnérabilités d'une application de test (OWASP Top 10), correctifs, journalisation centralisée et rapport d'audit." },
      en: { title: "Application security audit & hardening", scope: "Vulnerability assessment of a test application (OWASP Top 10), fixes, centralized logging and an audit report." },
    },
    roadmap: {
      fr: ["Bases solides : réseaux (TCP/IP, DNS, HTTP), Linux et scripting Python/Bash.", "OWASP Top 10, analyse de logs, notions de SIEM et de détection.", "Pratique encadrée : plateformes de CTF légales (TryHackMe, Hack The Box).", "Rédaction : rapports d'audit clairs, priorisation des risques."],
      en: ["Solid basics: networking (TCP/IP, DNS, HTTP), Linux and Python/Bash scripting.", "OWASP Top 10, log analysis, SIEM and detection fundamentals.", "Hands-on practice on legal CTF platforms (TryHackMe, Hack The Box).", "Writing: clear audit reports and risk prioritisation."],
    },
  },
  cloud_devops: {
    id: "cloud_devops", domains: ["cloud", "devops_platform", "systems_infrastructure"], tasks: ["deploy_cloud", "administer_systems", "develop_code"],
    synonyms: words(["devops", "dev ops", "cloud", "sre", "kubernetes", "k8s", "docker", "aws", "azure", "gcp", "google cloud", "infra", "infrastructure", "platform engineer", "ci/cd", "ci cd", "cicd", "terraform", "ansible", "sysadmin", "administrateur systeme", "system administrator"]),
    skills: words(["docker", "kubernetes", "terraform", "ansible", "ci-cd", "ci/cd", "github-actions", "github actions", "linux", "aws", "azure", "gcp", "go", "jenkins"]),
    project: {
      fr: { title: "Plateforme de déploiement automatisée", scope: "Conteneurisation d'une application, pipeline CI/CD, infrastructure déclarative (Terraform) et supervision (métriques, alertes)." },
      en: { title: "Automated deployment platform", scope: "Containerised app, CI/CD pipeline, declarative infrastructure (Terraform) and monitoring (metrics, alerts)." },
    },
    roadmap: {
      fr: ["Linux, réseaux et scripting : la base de tout poste DevOps.", "Docker puis Kubernetes (déploiements, services, config).", "CI/CD (GitHub Actions ou GitLab CI) et infrastructure as code (Terraform).", "Un fournisseur cloud en profondeur (AWS, Azure ou GCP) et la supervision."],
      en: ["Linux, networking and scripting: the foundation of any DevOps role.", "Docker, then Kubernetes (deployments, services, config).", "CI/CD (GitHub Actions or GitLab CI) and infrastructure as code (Terraform).", "One cloud provider in depth (AWS, Azure or GCP) plus monitoring."],
    },
  },
  data_ai: {
    id: "data_ai", domains: ["data", "ai_ml"], tasks: ["build_pipelines", "clean_data", "create_dashboards", "develop_code"],
    synonyms: words(["data", "donnees", "donnee", "ia", "ai", "intelligence artificielle", "artificial intelligence", "machine learning", "ml", "deep learning", "data science", "data scientist", "data engineer", "data engineering", "data analyst", "analyste", "bi", "business intelligence", "big data", "nlp", "llm", "computer vision", "vision par ordinateur", "analytics"]),
    skills: words(["python", "sql", "pandas", "numpy", "apache-spark", "apache-airflow", "apache-kafka", "spark", "airflow", "kafka", "dbt", "power-bi", "power bi", "scikit-learn", "tensorflow", "pytorch", "jupyter", "postgresql", "mongodb"]),
    project: {
      fr: { title: "Pipeline de données et modèle en production", scope: "Ingestion d'un jeu de données public, nettoyage, entrepôt SQL, orchestration planifiée, puis modèle ou tableau de bord exposé." },
      en: { title: "Data pipeline & production model", scope: "Ingest a public dataset, clean it, load a SQL warehouse, schedule orchestration, then expose a model or dashboard." },
    },
    roadmap: {
      fr: ["SQL avancé (jointures, fenêtres) et Python (pandas, NumPy).", "Modélisation et qualité des données ; orchestration (Airflow) et dbt.", "Machine learning : scikit-learn, évaluation rigoureuse, puis deep learning si IA.", "Mise en production : API, conteneurs, suivi des modèles et des données."],
      en: ["Advanced SQL (joins, window functions) and Python (pandas, NumPy).", "Data modelling and quality; orchestration (Airflow) and dbt.", "Machine learning: scikit-learn and rigorous evaluation, then deep learning for AI roles.", "Production: APIs, containers, model and data monitoring."],
    },
  },
  backend: {
    id: "backend", domains: ["software_development"], tasks: ["develop_code", "design_architecture", "test_qa"],
    synonyms: words(["backend", "back-end", "back end", "logiciel", "software engineer", "software developer", "developpeur logiciel", "ingenieur logiciel", "api", "apis", "java", "spring", "spring boot", ".net", "dotnet", "c#", "django", "fastapi", "microservices", "microservice", "golang"]),
    skills: words(["java", "spring-boot", "spring boot", "python", "django", "flask", "fastapi", "dotnet", ".net", "csharp", "c#", "go", "postgresql", "mysql", "docker", "node-js", "node.js", "express", "laravel", "php"]),
    project: {
      fr: { title: "API métier robuste", scope: "API REST documentée (OpenAPI) avec base relationnelle, authentification, tests automatisés, conteneur Docker et CI." },
      en: { title: "Robust business API", scope: "Documented REST API (OpenAPI) with a relational database, authentication, automated tests, Docker container and CI." },
    },
    roadmap: {
      fr: ["Un langage backend en profondeur (Java/Spring, Python/FastAPI ou Node.js).", "Bases de données relationnelles : modélisation, index, transactions.", "Conception d'API, sécurité (authentification, OWASP) et tests.", "Docker, CI et notions d'architecture (couches, microservices)."],
      en: ["One backend language in depth (Java/Spring, Python/FastAPI or Node.js).", "Relational databases: modelling, indexes, transactions.", "API design, security (authentication, OWASP) and testing.", "Docker, CI and architecture basics (layers, microservices)."],
    },
  },
  fullstack: {
    id: "fullstack", domains: ["software_development"], tasks: ["develop_code", "test_qa", "design_architecture"],
    synonyms: words(["full stack", "full-stack", "fullstack", "frontend", "front-end", "front end", "web", "site web", "website", "react", "angular", "vue", "vue.js", "next.js", "javascript", "typescript", "developpeur web", "web developer"]),
    skills: words(["javascript", "typescript", "react", "angular", "vue-js", "vue.js", "next-js", "next.js", "node-js", "node.js", "express", "php", "laravel", "html", "css"]),
    project: {
      fr: { title: "Application web full-stack déployée", scope: "Application métier avec front React (ou équivalent), API, base de données, authentification, tests et déploiement en ligne." },
      en: { title: "Deployed full-stack web app", scope: "Business app with a React (or similar) front end, API, database, authentication, tests and online deployment." },
    },
    roadmap: {
      fr: ["JavaScript/TypeScript solide, puis un framework front (React ou Angular).", "Un backend (Node.js/Express ou équivalent) et une base SQL.", "Qualité : tests, accessibilité, performances, sécurité web.", "Déploiement : Docker, CI et hébergement d'une démo publique."],
      en: ["Solid JavaScript/TypeScript, then a front-end framework (React or Angular).", "A backend (Node.js/Express or similar) and a SQL database.", "Quality: tests, accessibility, performance, web security.", "Deployment: Docker, CI and a public demo."],
    },
  },
};

/** Ordre de départage (du plus spécifique au plus général). */
const ORDER: RoleId[] = ["mobile", "cybersecurity", "cloud_devops", "data_ai", "backend", "fullstack"];
const count = (re: string, text: string) => text.match(new RegExp(re, "g"))?.length ?? 0;

export const roleDef = (id: RoleId) => DEFS[id];
export const roleLabel = (id: RoleId, lang: "fr" | "en" = "fr") => ROLE_LABELS[id][lang];

/** Poste visé dans un texte libre (FR/EN), ou null. */
export function detectRole(text: string): RoleId | null {
  const n = normalizeKey(text);
  let best: RoleId | null = null;
  let bestCount = 0;
  for (const id of ORDER) {
    const c = count(DEFS[id].synonyms, n);
    if (c > bestCount) {
      best = id;
      bestCount = c;
    }
  }
  return best;
}

type RoleOffer = Pick<MarketOffer, "title" | "domain" | "rules">;

/** Pertinence d'une offre pour un poste : domaine (+3), titre (+3), compétences (≤ +3), tâches (≤ +2). */
export function roleRelevance(o: RoleOffer, id: RoleId): { score: number; exact: boolean } {
  const d = DEFS[id];
  const domain = Boolean(o.domain && d.domains.includes(o.domain));
  const title = count(d.synonyms, normalizeKey(o.title)) > 0;
  const tools = [...o.rules.projects.requiredTools, ...o.rules.projects.desiredTools]
    .filter((r) => count(d.skills, normalizeKey(`${r.skill_id} ${o.rules.labels?.[r.skill_id] ?? ""}`)) > 0).length;
  const tasks = o.rules.projects.tasks.filter((t) => d.tasks.includes(t.task_id)).length;
  return {
    score: (domain ? 3 : 0) + (title ? 3 : 0) + Math.min(3, tools) + Math.min(2, tasks),
    exact: title || (domain && tools >= 1) || tools >= 2,
  };
}

export type RoleMatchMode = "exact" | "closest" | "market";

/** Offres du poste : correspondances exactes, sinon les plus proches, sinon tout le marché (repli explicite). */
export function filterOffersForRole<T extends RoleOffer & { id: string }>(offers: T[], id: RoleId, minOffers = 2): { offers: T[]; matched: number; mode: RoleMatchMode } {
  const scored = offers.map((o) => ({ o, ...roleRelevance(o, id) }))
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || a.o.title.localeCompare(b.o.title) || a.o.id.localeCompare(b.o.id));
  const exact = scored.filter((s) => s.exact);
  if (exact.length >= minOffers) return { offers: exact.map((s) => s.o), matched: exact.length, mode: "exact" };
  const close = scored.filter((s) => s.score > 0);
  if (close.length) return { offers: close.slice(0, Math.max(minOffers, Math.min(5, close.length), exact.length)).map((s) => s.o), matched: exact.length, mode: "closest" };
  return { offers: [...offers], matched: 0, mode: "market" };
}

export type KeySkill = SkillDemand & { coverage: TrendCoverage };
export type RoleTrend = TrendItem & { coverage: TrendCoverage };
export type RoleRecommendations = {
  role: RoleId; mode: RoleMatchMode; matched: number; totalOffers: number; radarHistory: boolean;
  offers: { id: string; title: string; company: string | null; total: number | null }[];
  keySkills: KeySkill[]; certifications: CertRecommendation[]; projects: ProjectIdea[]; trends: RoleTrend[];
  roadmap: Bi[];
};

type RecoOffer = MarketOffer & { company?: string | null; total?: number | null };

/** Certifications, compétences clés, idées de projets et tendances calculées uniquement sur les offres du poste. */
export function buildRoleRecommendations(input: {
  role: RoleId; offers: RecoOffer[]; candidate: Candidate; cfg: ScoringConfig;
  catalog: (CatalogCert & { level: string | null })[]; heldCertIds: string[]; lang?: "fr" | "en";
}): RoleRecommendations {
  const { role, candidate, cfg } = input;
  const lang = input.lang ?? "fr";
  const d = DEFS[role];
  const f = filterOffersForRole(input.offers, role);
  const market: MarketOffer[] = f.offers.map((o) => ({ id: o.id, title: o.title, domain: o.domain, profile_mode: o.profile_mode, publishedAt: o.publishedAt, rules: o.rules }));
  const categories = new Set(market.flatMap((o) => o.rules.certifications.categories));
  const base = buildMarketRecommendations({
    offers: market, candidate, cfg, heldCertIds: input.heldCertIds, maxCerts: 4, maxProjects: 2,
    catalog: input.catalog.filter((c) => categories.has(c.category_id)),
  });
  const demand = marketDemand(market);
  const cov = (key: string, kind: "skill" | "task") => trendCoverage({ kind, key } as TrendItem, candidate);
  const keySkills = demand.skills.slice(0, 8).map((s) => ({ ...s, coverage: cov(s.skill_id, "skill") }));

  // Projet phare du poste : compétences demandées non encore prouvées (niveau 1 ou 2) et tâches attendues.
  const proven = new Set(candidate.projects.flatMap((p) => p.skills.filter((s) => tierOf(p, s) <= 2).map((s) => s.skill_id)));
  const done = new Set(candidate.projects.flatMap((p) => p.tasks.map((t) => t.task_id)));
  const skills = demand.skills.filter((s) => !proven.has(s.skill_id)).slice(0, 5);
  const tasks = demand.tasks.filter((t) => !done.has(t.task_id)).sort((a, b) => Number(d.tasks.includes(b.task_id)) - Number(d.tasks.includes(a.task_id))).slice(0, 3);
  const projects: ProjectIdea[] = [];
  if (skills.length || tasks.length) {
    const tpl = d.project[lang];
    const h: Hypothesis = { certIds: [], projects: [{ name: tpl.title, kind: d.domains[0], skills: skills.map((s) => s.skill_id), tasks: tasks.map((t) => t.task_id), github: true, proofTier: 1 }] };
    const imp = impactOnOffers(market, candidate, cfg, h, []);
    if (imp.avgGain > 1e-9) {
      const f1 = (x: number) => (lang === "fr" ? x.toFixed(1).replace(".", ",") : x.toFixed(1));
      projects.push({
        kind: "project", id: `role:${role}`, domain: d.domains[0], title: tpl.title, scope: tpl.scope,
        deliverables: lang === "fr"
          ? ["Dépôt GitHub public avec README (objectif, architecture, lancement)", "Tests automatisés et intégration continue", "Démo déployée ou vidéo de démonstration", "Au moins 5 commits réguliers (signal « dépôt actif »)"]
          : ["Public GitHub repository with a README (goal, architecture, how to run)", "Automated tests and continuous integration", "Deployed demo or demo video", "At least 5 regular commits (\"active repository\" signal)"],
        skills: skills.map((s) => ({ skill_id: s.skill_id, label: s.label })), tasks: tasks.map((t) => ({ task_id: t.task_id, label: t.label })),
        ...imp, effort: skills.length <= 2 ? (lang === "fr" ? "faible à moyen (2 à 4 semaines)" : "low to medium (2 to 4 weeks)") : lang === "fr" ? "moyen (4 à 6 semaines)" : "medium (4 to 6 weeks)",
        priority: imp.avgGain,
        why: lang === "fr"
          ? [`Couvre les compétences les plus demandées pour ${ROLE_LABELS[role].fr} que vous n'avez pas encore prouvées.`, `Impact estimé avec preuve GitHub : +${f1(imp.avgGain)} pts en moyenne, ${imp.offersImproved} offre(s) améliorée(s).`]
          : [`Covers the most requested ${ROLE_LABELS[role].en} skills you have not proven yet.`, `Estimated impact with GitHub proof: +${f1(imp.avgGain)} pts on average, ${imp.offersImproved} offer(s) improved.`],
        hypothesis: h,
      });
    }
  }
  projects.push(...base.projects.filter((p) => !projects.some((x) => JSON.stringify(x.hypothesis) === JSON.stringify(p.hypothesis))).slice(0, 2 - projects.length));

  const radar = marketTrends(market);
  const rising = radar.items.filter(isRising);
  const trendItems = (rising.length ? rising : radar.items).slice(0, 5).map((t) => ({ ...t, coverage: trendCoverage(t, candidate) }));

  return {
    role, mode: f.mode, matched: f.matched, totalOffers: market.length, radarHistory: radar.history,
    offers: [...f.offers].sort((a, b) => (b.total ?? 0) - (a.total ?? 0) || a.title.localeCompare(b.title)).slice(0, 5)
      .map((o) => ({ id: o.id, title: o.title, company: o.company ?? null, total: o.total ?? null })),
    keySkills, certifications: base.certifications, projects, trends: trendItems,
    roadmap: d.roadmap.fr.map((fr, i) => ({ fr, en: d.roadmap.en[i] })),
  };
}
