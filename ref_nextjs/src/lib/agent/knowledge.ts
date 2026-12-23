/**
 * Base de connaissances bilingue du Coach PFE (phase 14) : fonctionnement de la plateforme, carrière PFE, conseils RH.
 * Correspondance déterministe par mots-clés (texte normalisé, mots entiers) ; aucun appel externe.
 */
import { normalizeKey } from "../import/normalize";
import type { Lang } from "./lang";

export type Audience = "student" | "company" | "guest";
type Text = { title: string; bullets: string[] };
export type KnowledgeEntry = { id: string; audience: Audience[]; keys: string[]; fr: Text; en: Text; href?: string };

const ALL: Audience[] = ["student", "company", "guest"];
const S: Audience[] = ["student", "guest"];
const C: Audience[] = ["company"];

export const KNOWLEDGE: KnowledgeEntry[] = [
  {
    id: "platform", audience: ALL, keys: ["comment marche", "comment fonctionne", "fonctionnement", "plateforme", "how does it work", "how does the platform work", "how it works", "platform", "a quoi sert", "what is pfe match", "c'est quoi pfe match"],
    fr: { title: "Comment fonctionne PFE-MATCH", bullets: ["Les étudiants remplissent un profil structuré : informations, certifications, projets (avec preuves) et expériences.", "Les entreprises publient des offres et choisissent elles-mêmes les critères, les points et les pondérations (total 100 %).", "Un moteur déterministe calcule un score transparent : chaque point a une raison lisible, rien n'est opaque.", "Le système classe, il ne refuse jamais : la décision appartient toujours à une personne.", "Le simulateur « Et si... ? » montre l'effet d'une certification ou d'un projet avant de s'y lancer."] },
    en: { title: "How PFE-MATCH works", bullets: ["Students fill in a structured profile: personal details, certifications, projects (with proof) and experience.", "Companies publish offers and choose their own criteria, points and weights (100% in total).", "A deterministic engine computes a transparent score: every point has a readable reason.", "The system ranks, it never rejects: a human always makes the decision.", "The “What if...?” simulator shows the effect of a certification or project before you start it."] },
  },
  {
    id: "score", audience: ALL, keys: ["score", "calcule", "calcul du score", "note", "notation", "ponderation", "how is the score", "scoring", "how am i scored", "points"],
    fr: { title: "Comment le score est calculé", bullets: ["Score = Σ pondération × maîtrise de chaque catégorie (Projets, Certifications, Expériences), sur 100.", "Projets : outils indispensables et souhaitables, tâches réalisées, signaux de fiabilité (dépôt public, dépôt actif, rôle précisé).", "Certifications : niveau de points (1 à 3) des certifications de la catégorie demandée, au plus 2 par catégorie, plafond fixé par l'offre.", "Expériences : durée pertinente, missions attendues, type de poste et secteur.", "La stratégie de l'offre (standard, polyvalent, spécialiste) peut ajuster légèrement le total ; l'indice de preuve mesure la part vérifiée."] },
    en: { title: "How the score is computed", bullets: ["Score = Σ weight × mastery for each category (Projects, Certifications, Experience), out of 100.", "Projects: required and desired tools, tasks, reliability signals (public repo, active repo, stated role).", "Certifications: point tier (1 to 3) of certifications in the requested category, at most 2 per category, capped by the offer.", "Experience: relevant duration, expected missions, position type and sector.", "The offer strategy (standard, balanced, specialist) may slightly adjust the total; the proof index measures the verified share."] },
  },
  {
    id: "proof", audience: S, keys: ["preuve", "niveau de preuve", "indice de preuve", "proof", "proof level", "trust", "verifie", "verified", "code prive", "private code", "attestation"],
    fr: { title: "Les niveaux de preuve", bullets: ["Niveau 1 (100 %) : dépôt GitHub public analysé, démo déployée ou attestation d'encadrant ou d'entreprise.", "Niveau 2 (75 %) : vidéo de démonstration + description d'architecture d'au moins 80 caractères.", "Niveau 3 (45 %) : un lien ou une description sans preuve complète ; niveau 4 (20 %) : texte seul.", "Un projet à code privé peut atteindre le niveau 1 grâce à une démo en ligne ou une attestation.", "En mode final, la confiance multiplie les points ; l'indice de preuve est toujours affiché aux recruteurs."] },
    en: { title: "Proof levels", bullets: ["Level 1 (100%): analysed public GitHub repo, deployed demo, or a supervisor/company attestation.", "Level 2 (75%): demo video + an architecture description of at least 80 characters.", "Level 3 (45%): a link or description without full proof; level 4 (20%): text only.", "A private-code project can reach level 1 with an online demo or an attestation.", "In final mode, confidence multiplies points; recruiters always see the proof index."] },
  },
  {
    id: "improve_profile", audience: S, keys: ["ameliorer mon profil", "ameliorer profil", "renforcer mon profil", "improve my profile", "improve profile", "better profile", "profil plus fort", "stronger profile", "completer mon profil"],
    fr: { title: "Améliorer son profil rapidement", bullets: ["Complétez l'étape 1 (ville, établissement, niveau) : sans elle, vous ne pouvez pas postuler.", "Ajoutez des liens de preuve à vos projets (GitHub public, démo, vidéo + architecture) : c'est le levier le plus rapide.", "Déclarez les outils et tâches réellement utilisés : ils sont comparés aux critères des offres.", "Visez une certification de niveau 1 ou 2 dans la catégorie de votre poste cible.", "Testez chaque idée dans le simulateur « Et si... ? » pour voir le gain réel avant d'investir du temps."] },
    en: { title: "Strengthen your profile quickly", bullets: ["Complete step 1 (city, school, study level): you cannot apply without it.", "Add proof links to your projects (public GitHub, demo, video + architecture): the fastest lever.", "Declare the tools and tasks you really used: they are matched against offer criteria.", "Aim for a tier 1 or 2 certification in your target role's category.", "Test each idea in the “What if...?” simulator to see the real gain before investing time."] },
    href: "/student/profile",
  },
  {
    id: "github", audience: S, keys: ["github", "depot", "repo", "repository", "readme", "commit", "portfolio"],
    fr: { title: "Un GitHub qui convainc", bullets: ["Rendez publics 2 ou 3 projets représentatifs de votre poste cible, plutôt que 20 dépôts vides.", "README clair : objectif, captures, architecture, commandes de lancement, résultats.", "Fichiers de dépendances (requirements.txt, package.json, pom.xml) et Dockerfile : la plateforme y détecte vos compétences.", "Des tests et une intégration continue (.github/workflows) prouvent la rigueur.", "Des commits réguliers (au moins 5, récents) activent le signal « dépôt actif »."] },
    en: { title: "A convincing GitHub", bullets: ["Make 2 or 3 projects representative of your target role public, rather than 20 empty repos.", "Clear README: goal, screenshots, architecture, run commands, results.", "Dependency files (requirements.txt, package.json, pom.xml) and a Dockerfile: the platform detects your skills from them.", "Tests and CI (.github/workflows) prove rigour.", "Regular commits (at least 5, recent) enable the “active repository” signal."] },
  },
  {
    id: "cv", audience: S, keys: ["cv", "curriculum", "resume", "resumé"],
    fr: { title: "Un CV de PFE efficace", bullets: ["Une page, structurée : formation, projets, expériences, compétences, certifications.", "Chaque projet : contexte, votre rôle, technologies, résultat chiffré et lien de preuve.", "Adaptez l'ordre des compétences au poste visé (mots-clés de l'offre).", "Astuce : importez votre CV PDF dans « Mon profil » pour pré-remplir la plateforme en brouillon."] },
    en: { title: "An effective internship CV", bullets: ["One page, structured: education, projects, experience, skills, certifications.", "Each project: context, your role, technologies, a measurable result and a proof link.", "Order skills to match the target role (keywords from the offer).", "Tip: import your PDF CV in “My profile” to pre-fill the platform as a draft."] },
    href: "/student/profile",
  },
  {
    id: "interview", audience: S, keys: ["entretien", "interview", "oral", "questions d'entretien", "interview questions", "prepare interview", "preparer un entretien"],
    fr: { title: "Préparer l'entretien PFE", bullets: ["Présentez 1 ou 2 projets en 2 minutes chacun : problème, choix techniques, difficultés, résultat.", "Révisez les bases du poste (ex. SQL et Python pour la data, HTTP et API pour le web, réseaux pour la cyber).", "Préparez la méthode STAR (Situation, Tâche, Action, Résultat) pour les questions comportementales.", "Renseignez-vous sur l'entreprise et préparez 2 ou 3 questions sur le sujet du PFE et l'encadrement."] },
    en: { title: "Preparing the internship interview", bullets: ["Pitch 1 or 2 projects in 2 minutes each: problem, technical choices, difficulties, result.", "Review the role's fundamentals (e.g. SQL and Python for data, HTTP and APIs for web, networking for security).", "Prepare the STAR method (Situation, Task, Action, Result) for behavioural questions.", "Research the company and prepare 2 or 3 questions about the PFE topic and supervision."] },
  },
  {
    id: "find_pfe", audience: S, keys: ["trouver un stage", "trouver un pfe", "find an internship", "find internship", "chercher un stage", "candidature spontanee", "where to find", "ou trouver", "quand commencer", "when to start", "timeline", "calendrier"],
    fr: { title: "Trouver son PFE au bon moment", bullets: ["Commencez 4 à 6 mois avant la date de début : les offres de PFE sortent souvent tôt.", "Postulez d'abord aux offres les plus compatibles (« Offres PFE », triées par compatibilité) et surveillez les dates limites.", "Complétez par des candidatures spontanées ciblées, avec un projet lié au métier de l'entreprise.", "Après un refus, ouvrez « Pourquoi ? » : les pistes chiffrées indiquent quoi renforcer."] },
    en: { title: "Finding your PFE at the right time", bullets: ["Start 4 to 6 months before the start date: internship offers are often published early.", "Apply first to the best-matching offers (“PFE offers”, sorted by compatibility) and watch deadlines.", "Add targeted spontaneous applications, with a project related to the company's business.", "After a rejection, open “Why?”: the quantified tips show what to strengthen."] },
    href: "/student/offers",
  },
  {
    id: "simulator", audience: S, keys: ["simulateur", "simulation", "et si", "what if", "what-if", "simulate", "simuler"],
    fr: { title: "Le simulateur « Et si... ? »", bullets: ["Choisissez une offre : une offre où vous avez postulé, ou n'importe quelle offre ouverte (mode simulation, aucune candidature créée).", "Ajoutez virtuellement des certifications du catalogue et des projets (outils, tâches, niveau de preuve).", "Il recalcule votre score avec les règles exactes de l'offre et affiche le gain, le rang estimé et le gain marginal de chaque élément.", "Rien n'est enregistré. Pour postuler pour de vrai, utilisez le bouton séparé « Postuler pour de vrai »."] },
    en: { title: "The “What if...?” simulator", bullets: ["Pick an offer: one you applied to, or any open offer (simulation mode, no application is created).", "Virtually add catalogue certifications and projects (tools, tasks, proof level).", "It recomputes your score with the offer's exact rules and shows the gain, the estimated rank and the marginal gain of each item.", "Nothing is saved. To really apply, use the separate “Apply for real” button."] },
    href: "/student/simulator",
  },
  {
    id: "apply", audience: S, keys: ["postuler", "candidater", "apply", "application", "date limite", "deadline", "candidature"],
    fr: { title: "Postuler", bullets: ["Il faut l'étape 1 du profil et au moins un projet ou une certification (les certifications restent facultatives).", "Votre score est calculé immédiatement et visible sur la page de l'offre.", "Après la date limite, l'offre n'accepte plus de candidature (contrôlé côté serveur et en base).", "Suivez vos candidatures et votre rang dans « Offres & Marché » → onglet « Déjà postulées »."] },
    en: { title: "Applying", bullets: ["You need profile step 1 and at least one project or certification (certifications stay optional).", "Your score is computed immediately and shown on the offer page.", "After the deadline, the offer no longer accepts applications (enforced server-side and in the database).", "Track your applications and rank in “Offers & market” → “Already applied” tab."] },
    href: "/student/offers?tab=applied",
  },
  {
    id: "certs_general", audience: S, keys: ["quelle certification", "quelles certifications", "certification utile", "which certification", "which certifications", "best certification", "certifs", "certification"],
    fr: { title: "Choisir une certification", bullets: ["Choisissez-la d'après votre poste cible : les offres valorisent des catégories précises (cloud, data, sécurité...).", "Préférez les niveaux de points 1 ou 2 (examens surveillés d'émetteurs reconnus).", "Commencez par un niveau fondamental ou associate : bon rapport effort / gain pour un PFE.", "Indiquez-moi votre poste PFE visé et je calcule les certifications les plus rentables pour vous."] },
    en: { title: "Choosing a certification", bullets: ["Pick it based on your target role: offers value specific categories (cloud, data, security...).", "Prefer point tiers 1 or 2 (proctored exams from recognised issuers).", "Start with a fundamental or associate level: good effort/gain ratio for an internship.", "Tell me your target PFE position and I'll compute the most profitable certifications for you."] },
  },
  {
    id: "learn", audience: S, keys: ["apprendre", "ressources", "cours", "formation gratuite", "learn", "resources", "courses", "free courses", "tutoriel", "tutorial", "se former"],
    fr: { title: "Apprendre efficacement (gratuitement)", bullets: ["Documentation officielle d'abord (Python, React, Kubernetes...) : à jour et gratuite.", "Pratique guidée : freeCodeCamp, Kaggle Learn, The Odin Project, parcours Microsoft Learn et AWS Skill Builder gratuits.", "Apprenez en construisant : un projet publié vaut plus que dix tutoriels suivis.", "Planifiez par sprints d'une semaine avec un livrable visible (commit, démo, article)."] },
    en: { title: "Learning effectively (for free)", bullets: ["Official documentation first (Python, React, Kubernetes...): up to date and free.", "Guided practice: freeCodeCamp, Kaggle Learn, The Odin Project, free Microsoft Learn and AWS Skill Builder paths.", "Learn by building: one published project beats ten tutorials.", "Plan one-week sprints with a visible deliverable (commit, demo, article)."] },
  },
  {
    id: "privacy", audience: ALL, keys: ["donnees personnelles", "confidentialite", "rgpd", "09-08", "cndp", "supprimer mon compte", "delete my account", "privacy", "personal data", "export"],
    fr: { title: "Vos données", bullets: ["Consentement explicite (loi 09-08) ; aucune donnée sensible demandée (ni CIN, ni photo, ni âge).", "Les entreprises ne voient que les candidats qui ont postulé à leurs offres (sécurité au niveau des lignes).", "Le coach ne lit que vos propres données et n'écrit jamais rien.", "Export JSON et suppression complète du compte dans « Confidentialité »."] },
    en: { title: "Your data", bullets: ["Explicit consent (Moroccan law 09-08); no sensitive data requested (no ID card, photo or age).", "Companies only see candidates who applied to their offers (row-level security).", "The coach only reads your own data and never writes anything.", "JSON export and full account deletion under “Privacy”."] },
    href: "/settings/privacy",
  },
  {
    id: "motivation", audience: S, keys: ["lettre de motivation", "cover letter", "motivation letter", "message de motivation"],
    fr: { title: "Lettre ou message de motivation", bullets: ["Court (10 à 15 lignes) et spécifique à l'offre : pourquoi ce sujet, pourquoi cette entreprise.", "Reliez 1 ou 2 projets aux missions de l'offre, avec un résultat concret.", "Terminez par votre disponibilité et la durée du PFE."] },
    en: { title: "Cover letter or motivation message", bullets: ["Short (10 to 15 lines) and specific: why this topic, why this company.", "Link 1 or 2 projects to the offer's missions, with a concrete result.", "End with your availability and the internship duration."] },
  },
  {
    id: "soft_skills", audience: S, keys: ["soft skills", "savoir etre", "communication", "travail en equipe", "teamwork", "leadership", "gestion du temps"],
    fr: { title: "Compétences comportementales", bullets: ["Montrez-les par des faits : projet d'équipe avec un rôle précis (c'est aussi un signal de fiabilité ici).", "Communication : un README clair et une démo de 3 minutes en disent beaucoup.", "Organisation : un planning et des commits réguliers prouvent la régularité."] },
    en: { title: "Soft skills", bullets: ["Show them with facts: a team project with a stated role (also a reliability signal here).", "Communication: a clear README and a 3-minute demo say a lot.", "Organisation: a plan and regular commits prove consistency."] },
  },
  // ---------------- RH ----------------
  {
    id: "rh_create", audience: C, keys: ["creer une offre", "publier une offre", "nouvelle offre", "create an offer", "create offer", "publish an offer", "new offer", "post a job", "assistant"],
    fr: { title: "Créer et publier une offre", bullets: ["« Nouvelle offre » : 5 étapes (offre, certifications, expériences, projets, pondérations).", "Astuce : collez ou dictez votre fiche de poste dans « Remplissage intelligent » pour tout pré-remplir.", "Fixez une date limite : le compte à rebours s'affiche aux candidats et les candidatures se ferment ensuite.", "Publiez depuis le résumé de l'offre : la publication est refusée tant que les pondérations ne font pas 100 %."] },
    en: { title: "Creating and publishing an offer", bullets: ["“New offer”: 5 steps (offer, certifications, experience, projects, weights).", "Tip: paste or dictate your job description in “Smart fill” to pre-fill everything.", "Set a deadline: candidates see a countdown and applications close afterwards.", "Publish from the offer summary: publishing is refused until weights total 100%."] },
    href: "/company/offers/new",
  },
  {
    id: "rh_weights", audience: C, keys: ["ponderation", "ponderations", "pourcentage", "weights", "weighting", "percentages", "categories"],
    fr: { title: "Bien régler les pondérations", bullets: ["Pour un PFE, les projets pèsent souvent le plus (ex. 45 %), puis certifications (35 %) et expériences (20 %).", "Une catégorie sans critère doit rester à 0 % ; le total doit faire exactement 100 %.", "Chaque modification recalcule immédiatement les scores et le classement (historique conservé).", "Vérifiez l'effet dans « Suggestions » : un poids élevé où tout le monde a 0 est signalé."] },
    en: { title: "Setting the weights", bullets: ["For an internship, projects often weigh most (e.g. 45%), then certifications (35%) and experience (20%).", "A category without criteria must stay at 0%; the total must be exactly 100%.", "Every change immediately recomputes scores and ranking (history kept).", "Check the effect in “Insights”: a high weight where everyone scores 0 is flagged."] },
  },
  {
    id: "rh_strategy", audience: C, keys: ["strategie", "strategy", "polyvalent", "balanced", "specialiste", "specialist", "profil de pointe", "standard"],
    fr: { title: "Stratégie de profil recherché", bullets: ["Standard : somme pondérée directe.", "Polyvalent : pénalise les gros écarts entre catégories (favorise les profils réguliers à moyenne égale).", "Spécialiste : bonus plafonné quand la maîtrise prouvée du critère principal dépasse 85 %.", "Choisissez « Spécialiste » pour un besoin très pointu, « Polyvalent » pour un poste transverse."] },
    en: { title: "Profile strategy", bullets: ["Standard: direct weighted sum.", "Balanced: penalises large gaps between categories (favours consistent profiles at equal average).", "Specialist: capped bonus when proven mastery of the main criterion exceeds 85%.", "Pick “Specialist” for a very sharp need, “Balanced” for a cross-functional role."] },
  },
  {
    id: "rh_ranking", audience: C, keys: ["classement", "ranking", "lire le classement", "candidats", "candidates", "indice de preuve", "trust score", "percentile", "decomposition"],
    fr: { title: "Lire le classement", bullets: ["Barre empilée : contribution de chaque catégorie ; badge « Preuve » : part du score vérifiée ; « P » : percentile.", "Filtrez par score, ville, établissement, certification, outil prouvé, statut ou preuve minimale.", "Ouvrez un candidat pour le dossier complet et le détail critère par critère.", "Mode anonymisé : masque nom, ville et établissement pour une première lecture sans biais."] },
    en: { title: "Reading the ranking", bullets: ["Stacked bar: each category's contribution; “Proof” badge: verified share of the score; “P”: percentile.", "Filter by score, city, school, certification, proven tool, status or minimum proof.", "Open a candidate for the full file and criterion-by-criterion detail.", "Anonymised mode hides name, city and school for an unbiased first read."] },
  },
  {
    id: "rh_selection", audience: C, keys: ["selection", "admettre", "retenir", "accept", "admit", "shortlist", "email", "mail", "envoyer", "send", "refuser", "reject"],
    fr: { title: "Sélection et emails", bullets: ["Admettez librement : cochez des candidats ou « Admettre les N premiers » (les refusés sont exclus).", "Chaque décision est enregistrée avec son auteur ; un refus exige un motif.", "Rédigez l'email avec des variables ({{prenom}}, {{offre}}, {{rang}}...) et vérifiez l'aperçu.", "Sans fournisseur configuré, les emails sont enregistrés dans le journal ; avec Resend, ils sont envoyés."] },
    en: { title: "Selection and emails", bullets: ["Admit freely: tick candidates or “Admit the top N” (rejected ones are excluded).", "Every decision is logged with its author; a rejection requires a reason.", "Write the email with variables ({{prenom}}, {{offre}}, {{rang}}...) and check the preview.", "Without a configured provider, emails are logged; with Resend, they are sent."] },
  },
  {
    id: "rh_fairness", audience: C, keys: ["candidats equitablement", "candidates fairly", "equite", "equitable", "equitablement", "biais", "fairness", "fairly", "fair", "bias", "discrimination", "anonymiser", "anonymise", "anonymized", "objectif", "objective"],
    fr: { title: "Équité du recrutement", bullets: ["Le nom, l'établissement, le genre, la photo et l'âge n'entrent jamais dans le score.", "Aucun rejet automatique : le classement aide, l'humain décide.", "Préférez des critères observables (outils prouvés, tâches réalisées) aux diplômes exacts.", "Utilisez le mode anonymisé pour la première lecture du classement."] },
    en: { title: "Fair recruitment", bullets: ["Name, school, gender, photo and age never enter the score.", "No automatic rejection: the ranking helps, a human decides.", "Prefer observable criteria (proven tools, completed tasks) over exact degrees.", "Use anonymised mode for the first read of the ranking."] },
  },
  {
    id: "rh_interview", audience: C, keys: ["questions d'entretien", "grille d'entretien", "interview grid", "interview questions", "evaluer un candidat", "evaluate a candidate", "entretien"],
    fr: { title: "Structurer l'entretien", bullets: ["Partez du dossier : demandez au candidat de présenter son projet le mieux prouvé.", "Questions techniques liées aux critères indispensables de l'offre, puis une mise en situation courte.", "Grille commune notée sur les mêmes critères pour tous les candidats (comparabilité, équité).", "Terminez par les attentes du PFE : sujet, encadrement, livrables."] },
    en: { title: "Structuring the interview", bullets: ["Start from the file: ask the candidate to present their best-proven project.", "Technical questions tied to the offer's required criteria, then a short case.", "A common grid scored on the same criteria for everyone (comparability, fairness).", "Close with PFE expectations: topic, supervision, deliverables."] },
  },
];

const PRIORITY = new Map(KNOWLEDGE.map((k, i) => [k.id, i]));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Meilleure entrée pour un message (score = mots des clés trouvées, priorité à l'ordre de la base). */
export function matchKnowledge(message: string, audience: Audience): KnowledgeEntry | null {
  const n = normalizeKey(message);
  let best: { e: KnowledgeEntry; score: number } | null = null;
  for (const e of KNOWLEDGE) {
    if (!e.audience.includes(audience)) continue;
    let score = 0;
    for (const k of e.keys) {
      const key = normalizeKey(k);
      if (new RegExp(`(?<![a-z0-9])${esc(key)}(?![a-z0-9])`).test(n)) score += key.split(" ").length;
    }
    if (score > 0 && (!best || score > best.score || (score === best.score && PRIORITY.get(e.id)! < PRIORITY.get(best.e.id)!))) best = { e, score };
  }
  return best?.e ?? null;
}

export const knowledgeText = (e: KnowledgeEntry, lang: Lang) => e[lang];
