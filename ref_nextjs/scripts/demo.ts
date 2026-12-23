/**
 * Données de démonstration (section 18). Usage :
 *   DEMO_PASSWORD=... npm run demo:seed   (recrée tout : idempotent)
 *   npm run demo:reset                    (supprime comptes @demo.pfematch.invalid et offres demo-*)
 * Offres marquées « Démonstration » (slug demo-*), entreprises réelles de la liste importée, profils fictifs.
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { serviceClient, requireEnv } from "./lib/db";
import { deleteAccount } from "../src/lib/account";
import { computeAndStoreScore } from "../src/lib/scoring/load";
import { CONSENT_POLICY_VERSION, CONSENT_PURPOSE } from "../src/lib/config";

const DOMAIN = "demo.pfematch.invalid";
const db = serviceClient();

type Role = {
  key: string; title: string; domain: string; desc: string; required: string[]; desired: string[]; tasks: string[];
  missions: string[]; certCats: string[]; weights: [number, number, number];
};
const ROLES: Role[] = [
  { key: "data-eng", title: "Data Engineer junior (PFE)", domain: "data", desc: "Concevoir et industrialiser des pipelines d'ingestion et de transformation de données.", required: ["custom:python", "custom:sql"], desired: ["custom:docker", "custom:apache-airflow", "custom:apache-spark"], tasks: ["build_pipelines", "clean_data"], missions: ["build_pipelines", "develop_code"], certCats: ["data", "cloud"], weights: [45, 35, 20] },
  { key: "fullstack", title: "Développeur Full Stack (PFE)", domain: "software_development", desc: "Développer une application web de gestion interne, du back-end à l'interface.", required: ["custom:javascript", "custom:react"], desired: ["custom:node-js", "custom:typescript", "custom:postgresql"], tasks: ["develop_code", "test_qa"], missions: ["develop_code", "design_architecture"], certCats: ["software_development"], weights: [55, 20, 25] },
  { key: "devops", title: "Ingénieur DevOps / Cloud (PFE)", domain: "devops_platform", desc: "Automatiser les déploiements et mettre en place l'observabilité de nos services.", required: ["custom:docker", "custom:kubernetes"], desired: ["custom:terraform", "custom:ci-cd", "custom:ansible"], tasks: ["deploy_cloud", "administer_systems"], missions: ["deploy_cloud", "administer_systems"], certCats: ["cloud", "devops_platform"], weights: [40, 40, 20] },
  { key: "ml", title: "Data Scientist / Machine Learning (PFE)", domain: "ai_ml", desc: "Construire des modèles de prévision de la demande et les mettre en production.", required: ["custom:python", "custom:scikit-learn"], desired: ["custom:pandas", "custom:pytorch", "custom:jupyter"], tasks: ["clean_data", "develop_code"], missions: ["develop_code", "clean_data"], certCats: ["ai_ml", "data"], weights: [50, 30, 20] },
  { key: "secu", title: "Analyste Cybersécurité (PFE)", domain: "cybersecurity", desc: "Participer à l'analyse des vulnérabilités et au durcissement du SI.", required: ["custom:python"], desired: ["custom:docker", "custom:git"], tasks: ["analyze_security", "administer_systems"], missions: ["analyze_security", "configure_networks"], certCats: ["cybersecurity", "networks_telecom"], weights: [30, 50, 20] },
  { key: "mobile", title: "Développeur Mobile Flutter (PFE)", domain: "software_development", desc: "Développer l'application mobile client (iOS et Android).", required: ["custom:flutter", "custom:dart"], desired: ["custom:git", "custom:ci-cd"], tasks: ["develop_code", "test_qa"], missions: ["develop_code"], certCats: ["software_development"], weights: [60, 15, 25] },
  { key: "bi", title: "Ingénieur BI et Reporting (PFE)", domain: "data", desc: "Mettre en place des tableaux de bord de pilotage pour les équipes métier.", required: ["custom:sql", "custom:power-bi"], desired: ["custom:python", "custom:dbt"], tasks: ["create_dashboards", "clean_data"], missions: ["create_dashboards", "clean_data"], certCats: ["data"], weights: [40, 35, 25] },
  { key: "backend", title: "Développeur Back-end Java (PFE)", domain: "software_development", desc: "Concevoir des API REST pour la plateforme de paiement.", required: ["custom:java", "custom:spring-boot"], desired: ["custom:docker", "custom:postgresql"], tasks: ["develop_code", "design_architecture"], missions: ["develop_code", "design_architecture"], certCats: ["software_development", "cloud"], weights: [50, 25, 25] },
];

type Student = {
  name: string; city: string; level: string; field: string; kind: string;
  skills: { id: string; proven: boolean }[]; tasks: string[]; certs: string[]; exp: { months: number; missions: string[]; type: string; sector: string }[];
  publicRepo?: boolean; team?: string;
};
const STUDENTS: Student[] = [
  { name: "Salma Bennani", city: "Rabat", level: "Cycle ingénieur", field: "data science", kind: "GitHub riche", skills: ["python", "sql", "docker", "apache-airflow", "pandas"].map((s) => ({ id: `custom:${s}`, proven: true })), tasks: ["build_pipelines", "clean_data"], certs: ["Azure Data Fundamentals", "dbt Analytics"], exp: [{ months: 3, missions: ["build_pipelines", "develop_code"], type: "stage", sector: "banque" }], publicRepo: true },
  { name: "Youness El Idrissi", city: "Casablanca", level: "Cycle ingénieur", field: "génie logiciel", kind: "GitHub riche", skills: ["javascript", "react", "node-js", "typescript", "postgresql"].map((s) => ({ id: `custom:${s}`, proven: true })), tasks: ["develop_code", "test_qa"], certs: [], exp: [{ months: 4, missions: ["develop_code"], type: "stage", sector: "services numériques" }], publicRepo: true, team: "Responsable du front-end et de l'intégration continue" },
  { name: "Imane Tazi", city: "Fès", level: "Master", field: "cloud computing", kind: "certifications nombreuses", skills: [{ id: "custom:docker", proven: false }, { id: "custom:kubernetes", proven: false }], tasks: ["deploy_cloud"], certs: ["AWS Certified Cloud Practitioner", "AWS Certified Solutions Architect - Associate", "Certified Kubernetes Administrator", "HashiCorp Certified: Terraform Associate"], exp: [] },
  { name: "Mehdi Alaoui", city: "Marrakech", level: "Cycle ingénieur", field: "intelligence artificielle", kind: "GitHub riche", skills: ["python", "scikit-learn", "pandas", "pytorch", "jupyter"].map((s) => ({ id: `custom:${s}`, proven: true })), tasks: ["clean_data", "develop_code"], certs: ["TensorFlow Developer"], exp: [{ months: 2, missions: ["develop_code"], type: "projet_academique", sector: "éducation" }], publicRepo: true },
  { name: "Khadija Ouazzani", city: "Tanger", level: "Licence", field: "réseaux", kind: "aucune certification", skills: [{ id: "custom:python", proven: false }], tasks: ["administer_systems"], certs: [], exp: [{ months: 6, missions: ["configure_networks", "user_support"], type: "stage", sector: "télécom" }] },
  { name: "Anas Berrada", city: "Rabat", level: "Cycle ingénieur", field: "sécurité informatique", kind: "certifications nombreuses", skills: [{ id: "custom:python", proven: true }, { id: "custom:git", proven: true }], tasks: ["analyze_security"], certs: ["CompTIA Security+", "CCNA", "eJPT"], exp: [{ months: 3, missions: ["analyze_security"], type: "stage", sector: "banque" }], publicRepo: true },
  { name: "Sara Chraibi", city: "Casablanca", level: "Master", field: "business intelligence", kind: "expérience longue", skills: [{ id: "custom:sql", proven: false }, { id: "custom:power-bi", proven: false }, { id: "custom:python", proven: false }], tasks: ["create_dashboards", "clean_data"], certs: ["PL-300"], exp: [{ months: 30, missions: ["create_dashboards", "clean_data"], type: "cdi", sector: "assurance" }] },
  { name: "Omar Kettani", city: "Agadir", level: "DUT", field: "développement mobile", kind: "GitHub riche", skills: ["flutter", "dart", "git"].map((s) => ({ id: `custom:${s}`, proven: true })), tasks: ["develop_code"], certs: [], exp: [], publicRepo: true },
  { name: "Nour El Houda Amrani", city: "Meknès", level: "Cycle ingénieur", field: "génie informatique", kind: "aucun stage", skills: [{ id: "custom:java", proven: false }, { id: "custom:spring-boot", proven: false }], tasks: ["develop_code"], certs: ["Oracle Certified Associate, Java"], exp: [] },
  { name: "Hamza Lahlou", city: "Oujda", level: "BTS", field: "systèmes et réseaux", kind: "GitHub vide", skills: [], tasks: [], certs: [], exp: [{ months: 2, missions: ["user_support"], type: "stage", sector: "administration" }] },
  { name: "Rania Benjelloun", city: "Rabat", level: "Cycle ingénieur", field: "data engineering", kind: "GitHub riche", skills: ["python", "sql", "apache-spark", "apache-kafka", "docker"].map((s) => ({ id: `custom:${s}`, proven: true })), tasks: ["build_pipelines"], certs: ["Databricks Certified Data Engineer Associate"], exp: [{ months: 6, missions: ["build_pipelines", "develop_code"], type: "stage", sector: "télécom" }], publicRepo: true },
  { name: "Ayoub Fassi", city: "Kénitra", level: "Master", field: "DevOps", kind: "expérience longue", skills: ["docker", "kubernetes", "terraform", "ansible", "ci-cd"].map((s) => ({ id: `custom:${s}`, proven: true })), tasks: ["deploy_cloud", "administer_systems"], certs: ["AZ-104"], exp: [{ months: 26, missions: ["deploy_cloud", "administer_systems"], type: "cdi", sector: "services numériques" }], publicRepo: true },
  { name: "Ghita Sqalli", city: "Fès", level: "Licence", field: "informatique de gestion", kind: "aucune certification", skills: [{ id: "custom:php", proven: false }, { id: "custom:mysql", proven: false }], tasks: ["develop_code"], certs: [], exp: [{ months: 3, missions: ["develop_code"], type: "stage", sector: "commerce" }] },
  { name: "Zakaria Naciri", city: "Casablanca", level: "Cycle ingénieur", field: "logiciel embarqué", kind: "GitHub vide", skills: [], tasks: [], certs: ["Python Institute PCEP"], exp: [] },
  { name: "Lina Hajji", city: "Salé", level: "Cycle ingénieur", field: "data et IA", kind: "profil équilibré", skills: [{ id: "custom:python", proven: true }, { id: "custom:sql", proven: false }, { id: "custom:power-bi", proven: false }], tasks: ["clean_data", "create_dashboards"], certs: ["Google Data Analytics"], exp: [{ months: 12, missions: ["clean_data", "create_dashboards"], type: "freelance", sector: "conseil" }], publicRepo: true },
];

async function listDemoUsers(): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const { data } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    ids.push(...data.users.filter((u) => u.email?.endsWith(`@${DOMAIN}`)).map((u) => u.id));
    if (data.users.length < 1000) return ids;
  }
}

async function reset() {
  const { data: offers } = await db.from("pfe_offers").select("id").like("slug", "demo-%");
  for (const o of offers ?? []) await db.from("pfe_offers").delete().eq("id", o.id);
  const users = await listDemoUsers();
  for (const id of users) {
    const r = await deleteAccount(db, id);
    if (!r.ok) {
      const { error } = await db.auth.admin.deleteUser(id);
      if (error) console.warn(`suppression ${id} : ${error.message}`);
    }
  }
  console.log(`Réinitialisé : ${offers?.length ?? 0} offre(s), ${users.length} compte(s) de démonstration supprimés.`);
}

async function makeUser(email: string, name: string, role: "student" | "company", password: string) {
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: { role }, user_metadata: { full_name: name } });
  if (error) throw new Error(`${email} : ${error.message}`);
  await db.auth.admin.updateUserById(data.user.id, { app_metadata: { role } });
  await db.from("consents").insert({ profile_id: data.user.id, purpose: CONSENT_PURPOSE, policy_version: CONSENT_POLICY_VERSION });
  return data.user.id;
}

async function findCert(name: string): Promise<string | null> {
  const { data } = await db.from("certification_catalog").select("cert_id").ilike("name", `%${name}%`).order("name").limit(1);
  return data?.[0]?.cert_id ?? null;
}

async function seed() {
  const password = requireEnv("DEMO_PASSWORD");
  if (password.length < 10) throw new Error("DEMO_PASSWORD : 10 caractères minimum.");
  await reset();

  const { data: companies } = await db.from("companies").select("id, name, city").eq("source", "feismo_2019").eq("it_probable", "oui").not("city", "is", null).order("name").limit(10);
  if (!companies?.length) throw new Error("Aucune entreprise importée : lancez npm run import:companies.");
  const accounts: string[] = [];
  const offerIds: string[] = [];

  for (let i = 0; i < 20; i++) {
    const company = companies[i % companies.length];
    const role = ROLES[i % ROLES.length];
    const rhEmail = `rh-${(i % companies.length) + 1}@${DOMAIN}`;
    let rh = (await db.from("profiles").select("id").eq("email", rhEmail).maybeSingle()).data?.id;
    if (!rh) {
      rh = await makeUser(rhEmail, `RH ${company.name}`, "company", password);
      await db.from("company_members").insert({ company_id: company.id, profile_id: rh });
      accounts.push(`${rhEmail} (entreprise ${company.name})`);
    }
    const { data: offer, error } = await db.from("pfe_offers").insert({
      company_id: company.id, created_by: rh, slug: `demo-${role.key}-${i + 1}-${randomUUID().slice(0, 4)}`,
      title: role.title, city: company.city, duration_months: 6, positions: 1 + (i % 2), domain_category_id: role.domain,
      start_date: "2027-02-01", description: `[Démonstration] ${role.desc}\n\nStage de fin d'études de 6 mois au sein de ${company.name}.`,
      status: "published", published_at: new Date(Date.now() - i * 86_400_000).toISOString(),
      // Phase 8 : au moins une offre « spécialiste » et une « équilibrée ».
      profile_mode: i % 5 === 1 ? "specialist" : i % 5 === 2 ? "balanced" : "standard",
      // Phase 11 : dates limites variées (une offre déjà close, une qui expire sous 24 h).
      deadline_at: new Date(Date.now() + (i === 19 ? -2 : i === 0 ? 0.8 : 3 + i * 2) * 86_400_000).toISOString(),
    }).select("id").single();
    if (error || !offer) throw new Error(error?.message);
    offerIds.push(offer.id);
    const [wp, wc, we] = role.weights;
    await db.from("offer_project_rules").insert([
      ...role.required.map((skill_id) => ({ offer_id: offer.id, criterion: "required_tool", skill_id, points: 3 })),
      ...role.desired.map((skill_id) => ({ offer_id: offer.id, criterion: "desired_tool", skill_id, points: 1 })),
      ...role.tasks.map((value) => ({ offer_id: offer.id, criterion: "task", value, points: 2 })),
      { offer_id: offer.id, criterion: "reliability_signal", value: "public_link", points: 1 },
      { offer_id: offer.id, criterion: "reliability_signal", value: "active_repo", points: 1 },
    ]);
    await db.from("offer_cert_rules").insert(role.certCats.flatMap((category_id) => [1, 2, 3].map((tier) => ({ offer_id: offer.id, category_id, tier, points: [5, 3, 1][tier - 1] }))));
    await db.from("offer_cert_settings").insert({ offer_id: offer.id });
    await db.from("offer_experience_rules").insert([
      { offer_id: offer.id, criterion: "duration", value: "over_24m", points: 5 },
      { offer_id: offer.id, criterion: "duration", value: "12_24m", points: 3 },
      { offer_id: offer.id, criterion: "duration", value: "under_12m", points: 1 },
      ...role.missions.map((value) => ({ offer_id: offer.id, criterion: "mission", value, points: 2 })),
    ]);
    await db.from("offer_weights").insert({ offer_id: offer.id, w_projects: wp, w_certifications: wc, w_experiences: we });
  }

  const { data: institutions } = await db.from("institutions").select("etablissement_id").eq("pertinence_it", "core").order("nom").limit(15);
  const pushed = new Date(Date.now() - 20 * 86_400_000).toISOString();
  for (const [i, s] of STUDENTS.entries()) {
    const email = `etudiant-${i + 1}@${DOMAIN}`;
    const id = await makeUser(email, s.name, "student", password);
    accounts.push(`${email} (${s.name}, ${s.kind})`);
    await db.from("profiles").update({ city: s.city }).eq("id", id);
    await db.from("student_profiles").update({
      institution_id: institutions?.[i % (institutions?.length || 1)]?.etablissement_id ?? null,
      study_level: s.level, field: s.field, graduation_year: 2027,
    }).eq("profile_id", id);

    if (s.skills.length) {
      const { data: p } = await db.from("student_projects").insert({
        student_id: id, name: `Projet ${s.field}`, kind: "Autre", description: `Projet de démonstration (${s.kind}).`,
        source_url: s.publicRepo ? `https://github.com/demo-pfematch/${i + 1}` : null, source_type: s.publicRepo ? "github" : null,
        repo_status: s.publicRepo ? "ok" : "unchecked", repo_meta: s.publicRepo ? { pushed_at: pushed, commits_count: 25, demo: true } : {},
        is_team_project: Boolean(s.team), role_text: s.team ?? null,
        declared_skills: s.skills.map((x) => x.id), declared_tasks: s.tasks,
      }).select("id").single();
      const proven = s.skills.filter((x) => x.proven);
      if (p && proven.length) {
        await db.from("project_evidence").insert(proven.map((x) => ({ project_id: p.id, skill_id: x.id, signal_type: "dependency", signal_detail: "démonstration" })));
      }
    }
    for (const name of s.certs) {
      const certId = await findCert(name);
      await db.from("student_certifications").insert({
        student_id: id, raw_name: name, cert_id: certId, review_status: certId ? "validated" : "pending_review",
        normalized_name: name.toLowerCase(),
      });
    }
    for (const e of s.exp) {
      const end = new Date(Date.now() - 30 * 86_400_000);
      const start = new Date(end);
      start.setUTCMonth(start.getUTCMonth() - e.months);
      await db.from("student_experiences").insert({
        student_id: id, company_name: "Entreprise de démonstration", position: "Stagiaire", position_type: e.type, sector: e.sector,
        start_date: start.toISOString().slice(0, 10), end_date: end.toISOString().slice(0, 10), missions: e.missions,
      });
    }
    // Candidatures : 3 offres par étudiant.
    for (let k = 0; k < 3; k++) {
      const offerId = offerIds[(i * 3 + k) % offerIds.length];
      const { data: app } = await db.from("applications").insert({ offer_id: offerId, student_id: id }).select("id").single();
      if (app) await computeAndStoreScore(db, app.id);
    }
  }

  // Une décision humaine par offre pour illustrer la page « Pourquoi ? » (aucune décision automatique).
  for (const offerId of offerIds.slice(0, 6)) {
    const { data: scored } = await db.from("score_results").select("application_id, total").eq("offer_id", offerId).order("total").limit(1);
    const { data: rh } = await db.from("pfe_offers").select("created_by").eq("id", offerId).single();
    const appId = scored?.[0]?.application_id;
    if (appId && rh?.created_by) {
      await db.from("applications").update({ status: "rejected" }).eq("id", appId);
      await db.from("human_decisions").insert({ application_id: appId, decided_by: rh.created_by, decision: "rejected", reason: "Démonstration : profil moins adapté aux outils indispensables." });
    }
  }
  console.log(`Démonstration prête : ${offerIds.length} offres, ${STUDENTS.length} étudiants. Mot de passe : DEMO_PASSWORD.`);
  for (const a of accounts) console.log(`  - ${a}`);
}

const cmd = process.argv[2];
(cmd === "reset" ? reset() : cmd === "seed" ? seed() : Promise.reject(new Error("Usage : demo.ts seed|reset"))).catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
