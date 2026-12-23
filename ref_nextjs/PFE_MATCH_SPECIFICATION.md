# PFE Match : spécification complète du projet

Version 1.0 · Périmètre : recrutement de PFE (projets de fin d'études) au Maroc
Porteur du projet : Youssef Naji · Nom de travail du produit : **PFE Match**
Langue de l'interface : français (le code, les noms de tables et de variables sont en anglais)

---

## 0. Comment utiliser ce document (consignes pour Kiro)

1. Lire le document en entier avant d'écrire du code.
2. Construire **phase par phase** (section 17). S'arrêter à la fin de chaque phase et attendre la validation humaine. Ne pas passer à la phase suivante sans accord.
3. Ne jamais écrire de clé secrète dans le code, dans un message ou dans un fichier versionné. Utiliser uniquement les noms de variables d'environnement de la section 16.
4. Quand une règle de ce document dit « par défaut », la valeur doit être **configurable** (table de configuration ou constante nommée), jamais écrite en dur dans plusieurs endroits.
5. Quand une information manque, ne pas inventer : ajouter une entrée dans la liste « Décisions ouvertes » (section 19) et utiliser la valeur par défaut indiquée.
6. Le moteur de score (section 8) est une **fonction pure en TypeScript**, testée unitairement, sans appel réseau, sans LLM.

---

## 1. Vision et problème

### 1.1 Le problème
Quand une entreprise publie une offre, elle reçoit des centaines de candidatures en quelques jours (l'exemple de référence : 500 candidatures en 3 jours). Les CV sont tous différents, donc difficiles à comparer ; les informations sont déclarées mais jamais vérifiées ; la lecture manuelle est presque impossible. Les logiciels de suivi de candidatures classiques (ATS comme Workable ou Lever) trient par mots-clés. Leur limite connue : des critères trop rigides (mot-clé exact, diplôme exact) qui écartent des candidats qualifiés. L'étude citée dans la présentation du projet (Harvard Business School et Accenture, *Hidden Workers*, 2021) indique que 88 % des employeurs interrogés reconnaissent écarter des candidats qualifiés.

### 1.2 L'idée
Remplacer le CV libre par un **profil structuré**, dont les éléments sont **vérifiables**, et laisser le **RH et son équipe d'ingénieurs choisir les critères et les points**. Le système calcule un **score clair et explicable**. Le RH garde la décision finale. On **classe** les profils, on **n'élimine** personne automatiquement.

### 1.3 Ce qui différencie PFE Match d'un ATS
| ATS classique | PFE Match |
|---|---|
| CV libre, mots-clés | Données structurées, comparables |
| Informations déclarées | Certifications et projets vérifiables (lien du badge, dépôt GitHub) |
| Score opaque (souvent similarité de texte) | Score à points définis par le RH, détail visible par critère |
| Rejet automatique possible | Aucun rejet automatique, classement seulement |
| Aucun retour au candidat | Explication du résultat et pistes de progression |

### 1.4 Première cible
**Les PFE et stages d'ingénieurs au Maroc**, d'abord dans l'informatique, la data et le cloud. Pour un PFE, les projets et les certifications pèsent plus que l'expérience, car l'expérience est encore courte.

---

## 2. Périmètre

### 2.1 Dans le périmètre de la v1
- Profil candidat en 4 étapes : informations, certifications, projets, expériences.
- Création d'offres PFE par l'entreprise en 5 étapes : offre, catégories de certifications, critères d'expérience, outils attendus dans les projets, pondérations.
- Moteur de score transparent et configurable (section 8).
- Classement des candidats pour chaque offre, avec le détail du score.
- Offres recommandées au candidat, avec pourcentage de compatibilité et compétences acquises (✓) ou à acquérir (✗).
- Pour un candidat non retenu : pourquoi, et quelles certifications ou expériences viser.
- Suggestions de mise à jour des critères et des offres pour l'entreprise.
- Extraction automatique des signaux d'un dépôt GitHub public (langages, dépendances, fichiers, activité).
- Catalogue de certifications avec classement automatique d'une certification inconnue dans une catégorie (LLM en extraction seulement, puis validation humaine).
- Interface d'administration : file de validation des certifications et des compétences inconnues.
- Consentement et suppression des données (loi marocaine 09-08, CNDP).

### 2.2 Hors périmètre de la v1 (à ne pas construire maintenant)
- Diffusion automatique vers LinkedIn, Indeed, Rekrute, Emploi.ma. Ces plateformes n'offrent pas d'API ouverte de publication. En v1, prévoir seulement : une page publique par offre, un bouton « copier le texte de l'offre » et le balisage Google for Jobs (schema.org JobPosting). La diffusion automatique viendra plus tard, plateforme par plateforme, avec un partenariat.
- Recrutement externe de postes permanents, mobilité interne, choix de consultants. Le moteur est conçu pour être réutilisé (seuls les critères et les points changent), mais ces usages viennent après les PFE.
- Vérification automatique obligatoire des certifications (voir section 9 : désactivée en phase de test).
- Application mobile native, paiement, messagerie interne, visioconférence.
- Tout calcul de similarité par **embeddings** ou recherche vectorielle (interdit, voir section 3).

---

## 3. Principes non négociables

1. **Pas d'embeddings, pas de recherche vectorielle.** Le rapprochement se fait par identifiants de compétences (dictionnaire + alias), jamais par similarité de texte.
2. **Score explicable.** Chaque point du score a une cause lisible : « +3 : Python prouvé dans le projet X (dépendance trouvée dans requirements.txt) ». Le détail est visible par le RH et par le candidat.
3. **Aucun rejet automatique.** Le système classe. Seul un humain passe une candidature au statut « refusée ».
4. **Le LLM ne note jamais.** Il sert uniquement à extraire ou à proposer : (a) transformer le texte d'une offre en checklist proposée, (b) classer une certification inconnue, (c) lire un README en champs structurés, (d) formuler des suggestions. Toute sortie du LLM est validée (schéma strict) et **confirmée par un humain** avant de compter.
5. **Les critères appartiennent à l'entreprise.** Catégories de certifications, niveaux, points, outils, tâches, pondérations : tout est choisi par le RH et son équipe, avec des valeurs par défaut proposées.
6. **Équité.** L'établissement d'enseignement, le nom, le genre, la photo et l'âge **n'entrent pas dans le score**. Un mode « classement anonymisé » (option, désactivé par défaut) masque l'identité du candidat dans la liste classée.
7. **Vie privée.** Consentement explicite, données minimales, droit à la suppression, accès strictement limité (section 15).
8. **Données fiables d'abord.** Ce qui est déclaré mais non vérifié compte moins que ce qui est vérifié, sauf en mode test (section 9).

---

## 4. Acteurs et rôles

| Rôle | Qui | Ce qu'il peut faire |
|---|---|---|
| `student` | Étudiant ou jeune diplômé | Créer et modifier son profil, ajouter projets, certifications, expériences ; voir les offres et son score ; postuler ; voir l'explication de son résultat ; supprimer son compte |
| `company` | RH ou ingénieur d'une entreprise | Créer une entreprise, publier des offres, définir critères et points, voir uniquement les candidats ayant postulé à ses offres, présélectionner |
| `admin` | Équipe PFE Match | Valider les certifications et compétences inconnues, gérer le catalogue, les alias, les écoles, voir les journaux |

Un utilisateur a **un seul rôle principal**. Authentification : GitHub OAuth pour les étudiants (via Supabase Auth), email avec lien magique ou mot de passe pour les entreprises. Les administrateurs sont créés à la main dans la base.

---

## 5. Parcours candidat (profil en 4 étapes)

Principe : le profil est **structuré**. Le candidat choisit dans des listes plutôt que d'écrire du texte libre, afin que les profils soient comparables. Chaque étape s'enregistre séparément et peut être reprise.

### Étape 1 sur 4 : informations personnelles
| Champ | Type | Règle |
|---|---|---|
| Nom complet | texte | obligatoire |
| Email | email | obligatoire, prérempli depuis GitHub si disponible |
| Téléphone | texte | optionnel, format international (+212...) |
| Ville | liste | liste de villes marocaines, obligatoire |
| Établissement | liste + recherche | issu de la table `institutions` (fichier `etablissements_maroc.csv`) ; champ libre si absent, avec envoi à la file admin |
| Niveau d'études | liste | par exemple « Cycle ingénieur », « Master », « Licence », « BTS », « DUT » |
| Filière | texte court | par exemple « data science » |
| Année de diplôme prévue | nombre | optionnel |
| Compte GitHub | texte | prérempli par OAuth, optionnel pour les non-développeurs |

Écran de consentement obligatoire avant la première sauvegarde (section 15).

### Étape 2 sur 4 : certifications
Chaque certification est une ligne. Champs :
| Champ | Type | Règle |
|---|---|---|
| Nom du certificat | recherche + texte libre | autocomplétion sur `certification_catalog` (nom et alias). Si aucun résultat, saisie libre acceptée |
| Catégorie | liste de 12 catégories (section 7) | **préremplie automatiquement** à partir du catalogue ; pour une certification inconnue, proposée par le LLM puis confirmée par le candidat et par l'admin |
| Émetteur | texte, prérempli | déduit du catalogue |
| Date d'obtention | date | optionnelle |
| Date d'expiration | date | optionnelle |
| Identifiant unique ou lien du badge | texte / URL | **optionnel en mode test** (voir section 9). Exemple : `credly.com/badges/...` |

Texte d'aide affiché près du champ lien : « Sert à vérifier la fiabilité : le système interroge l'émetteur et compare le nom du titulaire. »
Bouton : « + Ajouter un certificat ».

Comportement : si la certification est connue (présente dans le catalogue), elle est classée immédiatement (catégorie, niveau, compétences associées). Sinon, elle prend le statut `pending_review` et est visible dans la file admin. Une certification `pending_review` compte avec le niveau (tier) le plus bas (`3`) tant qu'elle n'est pas validée.

### Étape 3 sur 4 : projets
| Champ | Type | Règle |
|---|---|---|
| Nom du projet | texte | obligatoire |
| Type de projet | choix | Backend, Front-end, Full stack, Data / pipeline, Modèle ML, Mobile, DevOps / infra, Autre |
| Description | texte court | recommandé |
| Lien du projet | URL | GitHub, GitLab ou autre. Source principale de vérification |
| Votre rôle | texte court | obligatoire si le projet est en équipe (signal « Rôle précisé ») |
| Tâches réalisées | choix multiple | liste `task_taxonomy` : par exemple « Construire des pipelines », « Nettoyer les données », « Déployer dans le cloud », « Créer des dashboards » |
| Outils utilisés | choix multiple | liste issue de `skills` ; complétée automatiquement par l'analyse du dépôt |

Texte d'aide : « Sert à vérifier le projet : le système lit le dépôt (langages, activité, README). »
Sources acceptées, de la plus forte à la plus faible : dépôt GitHub public > dépôt GitLab public > lien de démo > archive téléversée. Un étudiant sans GitHub riche ne doit pas être exclu : il peut fournir un lien de démo ou une archive, avec un poids de fiabilité plus faible (section 8).

### Étape 4 sur 4 : expériences
| Champ | Type | Règle |
|---|---|---|
| Entreprise | recherche + texte | autocomplétion sur `companies` ; libre sinon |
| Secteur | liste | banque, télécom, logistique, industrie, conseil, etc. |
| Poste | texte | par exemple « Stagiaire data engineer » |
| Type de poste | liste | stage, CDD, CDI, freelance, projet académique, associatif |
| Période | deux dates | durée calculée en mois |
| Missions principales | choix multiple | liste `mission_taxonomy` : par exemple « Construire des pipelines », « Développer du code », « Concevoir ». **Les missions se choisissent dans une liste, ce qui rend les profils comparables** |

### Fin du profil
Un indicateur de complétude (0 à 100 %) est affiché. Le candidat peut postuler seulement si l'étape 1 est terminée et s'il a au moins un projet ou une certification.

---

## 6. Parcours entreprise (création d'une offre en 5 étapes + publication)

Le RH et son équipe d'ingénieurs définissent ce qu'ils cherchent. À chaque étape, un panneau **« Agent IA »** propose des choix (section 10) ; le RH accepte, modifie ou ignore. Rien n'est appliqué sans clic.

### Étape 1 : créer l'offre
Champs : titre, entreprise (préremplie), ville, durée du PFE en mois, date de début souhaitée, description (texte), domaine principal (une des 12 catégories, sert de filtre côté candidat), nombre de postes.
Aide : le RH peut coller le texte de son offre ; l'Agent IA propose alors une checklist (outils, tâches, catégories) à confirmer aux étapes suivantes.

### Étape 2 : choisir les catégories de certifications et leurs niveaux
- Le RH sélectionne une ou plusieurs catégories parmi les 12 (affichées en pastilles).
- Pour chaque catégorie sélectionnée, trois niveaux sont affichés avec des points par défaut : **Niveau 1 = 5 pts**, **Niveau 2 = 3 pts**, **Niveau 3 = 1 pt**.
- Chaque niveau contient des émetteurs ou des certifications. Le contenu par défaut vient de `certification_catalog.default_tier` ; le RH peut déplacer un élément d'un niveau à l'autre ou en ajouter. « Autres émetteurs » tombe en niveau 3.
- Exemple pour la catégorie « Cloud » :
  - Niveau 1 (5 pts) : Microsoft Azure, AWS, Google Cloud.
  - Niveau 2 (3 pts) : Oracle Cloud, IBM Cloud, Kubernetes (CKA), Terraform, CompTIA Cloud+, Coursera avec une université.
  - Niveau 3 (1 pt) : autres émetteurs.
- Agent IA (exemple) : « pour ce poste cloud, je suggère Azure et AWS en niveau 1, et Kubernetes ou Terraform en niveau 2 ».

### Étape 3 : critères d'expérience
Quatre onglets : **Durée**, **Type de poste**, **Secteur**, **Missions**.
- Durée (points par défaut) : plus de 2 ans = 5 pts (expérience longue sur des postes proches) ; 1 à 2 ans = 3 pts (intermédiaire) ; moins d'1 an = 1 pt (stage ou première expérience).
- Type de poste et secteur : le RH peut ajouter des points si le type (stage, CDI...) ou le secteur (par exemple logistique) correspond. Par défaut 0 point.
- Missions : le RH coche les missions attendues ; **2 pts par mission** par défaut.
- Agent IA (exemple) : « pour un poste de data engineer, je suggère de valoriser les missions pipelines et code ».

### Étape 4 : outils et tâches attendus dans les projets
Titre d'écran : « Outils et tâches attendus dans les projets · Offre : Data Engineer junior ».
| Bloc | Points par défaut | Exemple |
|---|---|---|
| Outils indispensables | 3 pts chacun | Python, SQL |
| Outils souhaitables | 1 pt chacun | Docker, Airflow (non cochés : Spark, Git, Power BI) |
| Tâches réalisées | 2 pts chacune | Construire des pipelines, Nettoyer les données (non cochées : Déployer dans le cloud, Créer des dashboards) |
| Signaux de fiabilité | 1 pt chacun | Lien public, Dépôt actif (non coché : Rôle précisé) |
- Les outils viennent de la table `skills` (autocomplétion par nom ou alias).
- Agent IA (exemple) : « pour ce poste, je propose Python et SQL comme outils indispensables ».

### Étape 5 : importance de chaque catégorie du score
Le RH répartit **100 %** entre trois catégories : **Projets**, **Expériences**, **Certifications**. Le total doit faire exactement 100 (le bouton « Valider les pondérations » est désactivé sinon). Une catégorie sans aucun critère défini doit avoir un poids de 0.
Valeurs par défaut proposées pour un PFE (à valider, voir section 19) : **Projets 45 %, Certifications 35 %, Expériences 20 %**.

### Publication
- Statuts d'une offre : `draft`, `published`, `closed`.
- À la publication : page publique `/offres/[slug]` avec balisage JSON-LD `JobPosting`, bouton « copier le texte de l'offre ».
- La publication automatique sur d'autres plateformes est hors périmètre (section 2.2).

### Après publication : côté entreprise
- Liste classée des candidats avec score, détail par catégorie et par critère (section 8).
- Filtres : score minimum, ville, établissement, catégorie de certification détenue, outil prouvé.
- Actions humaines : présélectionner, mettre en entretien, refuser (avec motif), accepter. Chaque action est enregistrée dans le journal d'audit.
- Le RH peut ajuster les points et les pondérations ; chaque changement est journalisé et les scores sont recalculés (version du calcul conservée).

---

## 7. Taxonomies

### 7.1 Les 12 catégories de certifications et de compétences
Les 6 catégories d'origine du projet ont été affinées pour plus de précision. La colonne de droite permet de retrouver les 6 groupes d'origine (utile pour les écrans ou les statistiques simplifiés).

| `category_id` | Libellé français | Libellé anglais | Groupe d'origine (6 catégories) |
|---|---|---|---|
| `software_development` | Développement logiciel | Software Development | Software Development |
| `data` | Données (ingénierie, analyse, BI, bases de données) | Data | Data & Artificial Intelligence |
| `ai_ml` | Intelligence artificielle et machine learning | AI & Machine Learning | Data & Artificial Intelligence |
| `cloud` | Cloud | Cloud | Cloud, Systems & DevOps |
| `devops_platform` | DevOps et ingénierie de plateforme | DevOps & Platform Engineering | Cloud, Systems & DevOps |
| `systems_infrastructure` | Systèmes et infrastructure | Systems & Infrastructure | Cloud, Systems & DevOps |
| `networks_telecom` | Réseaux et télécommunications | Networks & Telecommunications | Networks & Telecommunications |
| `cybersecurity` | Cybersécurité | Cybersecurity | Cybersecurity |
| `it_management_governance` | Gestion et gouvernance informatique (ITIL, projet, agile, audit, architecture) | IT Management & Governance | IT Management & Business Systems |
| `business_systems` | Systèmes métiers (ERP, CRM, low-code) | Business Systems | IT Management & Business Systems |
| `finance_audit_risk` | Finance, audit et risques (extension, hors IT) | Finance, Audit & Risk | extension |
| `languages` | Langues (extension) | Languages | extension |

Chaque certification a **une catégorie principale** et une **sous-catégorie** libre (par exemple « sécurité cloud », « réseaux cloud », « automatisation réseau »). Une certification qui touche deux domaines (par exemple une certification de sécurité sur le cloud) est classée dans sa catégorie principale ; la sous-catégorie précise le croisement.

### 7.2 Autres listes contrôlées
- **Niveau de certification** (`level`) : `fondamental`, `associate`, `professionnel`, `expert`, `specialite`.
- **Type d'examen** (`exam_type`) : `proctored_exam` (examen surveillé), `lab_practical` (examen pratique sur machine), `course_with_assessment` (cours avec évaluation), `course_only` (cours sans évaluation).
- **Statut d'une certification dans le catalogue** (`status`) : `actif`, `en_retrait`, `retire`, `a_venir`, `a_verifier`. Une certification retirée reste valable pour un candidat qui l'a obtenue avant son retrait ; elle n'est plus proposée à la saisie sauf recherche explicite.
- **Niveaux de points (tiers)** : 1 = 5 pts, 2 = 3 pts, 3 = 1 pt (modifiables par offre).
- **Règle par défaut d'attribution d'un tier** (`default_tier`, modifiable par l'admin et par le RH) :
  - examen surveillé ou pratique, émis par un émetteur de référence de la catégorie → tier 1 ;
  - examen surveillé ou pratique, autre émetteur reconnu → tier 2 ;
  - cours avec évaluation d'un émetteur fort (grande entreprise ou université sur une plateforme de cours, Cisco Networking Academy) → tier 2 ;
  - autres cours avec évaluation → tier 3 ;
  - cours sans évaluation, ou certification inconnue non validée → tier 3.
  Les « émetteurs de référence » par catégorie sont définis dans la table `certification_issuers` (colonne `top_for_categories`).
- **Types de poste d'expérience** : `stage`, `cdd`, `cdi`, `freelance`, `projet_academique`, `associatif`.
- **Missions** (`mission_taxonomy`) : liste de départ à compléter : construire des pipelines ; développer du code ; concevoir (architecture) ; nettoyer les données ; créer des dashboards ; déployer dans le cloud ; administrer des systèmes ; configurer des réseaux ; tester (assurance qualité) ; analyser la sécurité ; gérer un projet ; assurer le support utilisateurs.
- **Tâches de projet** (`task_taxonomy`) : mêmes valeurs que les missions pour le début, avec possibilité de les faire diverger plus tard.

---

## 8. Moteur de score (fonction pure, explicable)

### 8.1 Formule générale
Pour une offre `O` et un candidat `C` :

```
total = W_projets × S_projets + W_certifications × S_certifications + W_experiences × S_experiences
```
- `W_*` sont les pondérations de l'étape 5 (somme = 100).
- `S_*` est un nombre entre 0 et 1 : `S = min(1, points_obtenus / points_max)`.
- `total` est un nombre entre 0 et 100, stocké avec toute sa précision et affiché avec 1 décimale. Le pourcentage de « compatibilité » montré au candidat est `round(total)`.
- La fonction renvoie aussi un objet `breakdown` listant **chaque critère, les points obtenus, les points possibles, la preuve utilisée et la raison**.

### 8.2 Force de la preuve (`E`) et vérification
Chaque outil, tâche ou certification est affecté d'un multiplicateur de preuve :
| Situation | `E` ou `V` |
|---|---|
| Prouvé automatiquement (dépendance ou fichier trouvé dans le dépôt, badge vérifié auprès de l'émetteur) | 1,0 |
| Lien fourni et accessible, mais non analysable automatiquement | 0,6 |
| Déclaré seulement | 0,3 |
| Vérification échouée (nom du titulaire différent, lien inexistant) | 0 |

**Mode test** : si `VERIFICATION_ENABLED=false`, tout élément déclaré reçoit 1,0. Une bannière « Mode test : vérification désactivée » est affichée aux deux côtés. En production, on passe la variable à `true` sans réécrire le moteur.

### 8.3 Score Projets
Critères issus de l'étape 4 : outils indispensables (3 pts), outils souhaitables (1 pt), tâches (2 pts), signaux de fiabilité (1 pt). Les points peuvent être modifiés par le RH.
- Règle de l'**union des preuves** : un outil ou une tâche est compté **une seule fois**, avec la meilleure preuve trouvée sur l'ensemble des projets du candidat.
- Signaux de fiabilité : `Lien public` (au moins un projet avec dépôt public accessible), `Dépôt actif` (au moins un dépôt avec dernier push dans les 180 derniers jours **et** au moins 5 commits ; seuils configurables), `Rôle précisé` (au moins un projet d'équipe avec un rôle d'au moins 20 caractères).
- `points_obtenus = Σ (points du critère × E)` ; `points_max = Σ points de tous les critères sélectionnés`.

### 8.4 Score Certifications
- Seules comptent les certifications dont la catégorie est dans les catégories choisies par le RH (étape 2).
- Points d'une certification = `points du tier × V × facteur d'expiration`.
  - Le tier se détermine dans cet ordre : règle de l'offre sur la certification précise → règle de l'offre sur l'émetteur dans cette catégorie → `default_tier` du catalogue → 3.
  - Facteur d'expiration : 1,0 si valide ou sans date d'expiration ; **0,5 si expirée** (paramètre `expired_factor`, configurable par offre).
- Pour éviter qu'on « empile » des certifications, on ne compte que les **2 meilleures par catégorie** (`max_certs_per_category`, défaut 2).
- `points_max = cap_points` (défaut 10, modifiable par offre). `S_certifications = min(1, somme des points / cap_points)`.
- Une certification `pending_review` compte avec le tier 3.

### 8.5 Score Expériences
- **Expérience pertinente** = expérience qui contient au moins une mission cochée par le RH, ou dont le type de poste ou le secteur correspond à un critère à points.
- Durée : on additionne la durée des expériences pertinentes (en mois). Plus de 24 mois = 5 pts ; 12 à 24 mois = 3 pts ; moins de 12 mois = 1 pt ; aucune expérience pertinente = 0.
- Missions : 2 pts par mission cochée par le RH et retrouvée dans au moins une expérience. Type de poste et secteur : points définis par le RH (défaut 0), comptés une seule fois chacun.
- `points_max = 5 + points de toutes les autres règles sélectionnées`.
- Le multiplicateur `E` des expériences vaut 1 (elles sont déclaratives) ; la fiabilité d'une expérience pourra être renforcée plus tard (attestation).

### 8.6 Exemple chiffré de référence (doit devenir un test unitaire)
Offre « Data Engineer junior (PFE) », pondérations : Projets 45, Certifications 35, Expériences 20 ; mode test (`E = V = 1`).

- **Projets** : indispensables Python et SQL (6 pts), souhaitables Docker et Airflow (2 pts), tâches « Construire des pipelines » et « Nettoyer les données » (4 pts), signaux « Lien public » et « Dépôt actif » (2 pts) → `points_max = 14`. Le candidat prouve Python, SQL, Docker, la tâche pipelines, le lien public et le dépôt actif → 3+3+1+0+2+0+1+1 = **11** → `S = 11/14 = 0,7857` → contribution `35,36`.
- **Certifications** : catégorie « Data », cap 10. Le candidat détient Microsoft Azure Data Fundamentals (DP-900, émetteur de référence, tier 1 = 5 pts) et dbt Analytics Engineering (tier 2 = 3 pts) → **8** → `S = 0,8` → contribution `28,00`.
- **Expériences** : critères « durée » (max 5) et missions « Construire des pipelines » + « Développer du code » (4 pts) → `points_max = 9`. Le candidat a un stage de 3 mois (1 pt de durée) avec les deux missions (4 pts) → **5** → `S = 0,5556` → contribution `11,11`.
- **Total = 35,36 + 28,00 + 11,11 = 74,47 → affiché 74,5 (compatibilité 74 %)**.

### 8.7 Départage et cas limites
- Égalité : départager par score Projets, puis score Certifications, puis date de candidature. Le critère de départage utilisé est affiché.
- Un candidat à 0 est classé en dernier, jamais supprimé.
- Si une catégorie n'a aucun critère, son poids doit être 0 (la validation de l'étape 5 l'impose) ; sinon refuser le calcul avec une erreur explicite.
- Le calcul est **déterministe** : mêmes entrées = mêmes sorties. Il enregistre `engine_version` et les règles de l'offre à la date du calcul (`score_results.breakdown`).
- Propriétés à tester : ajouter une preuve ne diminue jamais le score ; le score reste entre 0 et 100 ; aucune valeur NaN ; l'ordre des critères ne change rien.

---

## 9. Vérification des certifications et des projets

### 9.1 Deux modes
| | Mode test (début) | Mode final |
|---|---|---|
| Variable | `VERIFICATION_ENABLED=false` | `VERIFICATION_ENABLED=true` |
| Certification | Nom saisi suffit, lien optionnel | Lien de badge ou identifiant demandé, vérifié auprès de l'émetteur |
| Multiplicateur | 1,0 pour tout | selon le tableau 8.2 |
| Pourquoi | On n'a pas encore de personnes avec de vraies certifications ; on teste l'application | Fiabilité du profil |

Le champ « lien du badge » existe dès le début dans la base et dans l'interface ; seul son caractère obligatoire et son poids changent.

### 9.2 Vérification d'une certification (mode final)
1. Le candidat colle une URL de badge ou un identifiant (Credly, lien Coursera, page de vérification d'un émetteur, JSON Open Badges).
2. Le serveur lit la page publique du badge (jamais d'identifiants du candidat), extrait le nom de la certification, l'émetteur, la date et le nom du titulaire.
3. Comparaison du nom du titulaire avec le nom du profil (normalisation : minuscules, sans accents, ordre des mots indifférent). Si cohérent : `auto_verified`. Si incohérent : `failed`. Si la page n'est pas lisible : `link_provided`.
4. Respecter les conditions d'utilisation de chaque plateforme, limiter la fréquence des requêtes, ne pas faire de collecte massive. Aucune API publique ne liste toutes les certifications : le catalogue est géré en interne (section 13).

### 9.3 Vérification d'un projet GitHub
Entrée : une URL `github.com/{owner}/{repo}`. Le serveur appelle l'API GitHub avec `GITHUB_TOKEN` (lecture seule, dépôts publics) :
- Métadonnées du dépôt : visibilité, dernier push, fork, archivé, étoiles.
- Langages (`/languages`), nombre de commits, nombre de contributeurs, date du dernier commit.
- Arborescence (trees API) et lecture de fichiers clés, limités en taille : `requirements.txt`, `pyproject.toml`, `package.json`, `pom.xml`, `build.gradle`, `Dockerfile`, `docker-compose.yml`, `.github/workflows/*`, `README.md` (20 Ko maximum), dossiers `tests/`, `dags/`, `notebooks/`.
- Les résultats sont enregistrés dans `student_projects.repo_meta` et dans `project_evidence` (un enregistrement par compétence détectée, avec le type de signal et la valeur).
- Règles de détection (table `skill_evidence_rules`, à amorcer) : par exemple *Python* ← langage Python ; *SQL* ← fichiers `.sql` ou bibliothèques `sqlalchemy`, `psycopg2` ; *Docker* ← `Dockerfile` ou `docker-compose.yml` ; *Apache Airflow* ← `apache-airflow` dans les dépendances ou dossier `dags/` ; *Apache Spark* ← `pyspark` ; *Power BI* ← fichier `.pbix` ; *CI/CD* ← fichiers dans `.github/workflows/`.
- Cache de 24 heures par dépôt ; gestion des erreurs (dépôt privé, supprimé, limite de requêtes) : le projet passe en `unreachable`, le signal « Lien public » est faux, le reste retombe à `E = 0,3`.
- Sources non GitHub (GitLab, démo, archive) : mêmes champs, preuve plus faible (`E = 0,6` si lien accessible, `0,3` sinon).

---

## 10. Utilisation du LLM (strictement encadrée)

Le LLM est appelé **côté serveur uniquement**, avec `temperature = 0`, sortie JSON validée par un schéma (zod). En cas d'échec de validation : une seule nouvelle tentative, puis repli vers « à classer par un humain ». Chaque appel est mis en cache (`llm_cache`, clé = fonction + hash de l'entrée) : **un même texte ne coûte jamais deux appels**. Aucune donnée personnelle (nom, email, téléphone) n'est envoyée au LLM.

| Fonction | Entrée | Sortie (schéma) | Qui valide |
|---|---|---|---|
| `offerToChecklist(texte)` | texte de l'offre | `{ required_tools[], desired_tools[], tasks[], suggested_cert_categories[], suggested_tiers[] }` avec identifiants de la table `skills` | le RH, aux étapes 2 à 4 |
| `classifyCertification(nom, émetteur, description)` | texte du badge ou de la certification | `{ category_id, subcategory, level, exam_type, skills[] }` | l'admin (file de validation) |
| `readmeToFields(readme)` | texte du README (20 Ko max) | `{ project_kind, tools[], tasks[] }` | complément, jamais seul : une compétence n'est comptée à `E = 1` que si un signal vérifiable la confirme |
| `phraseSuggestions(faits)` | faits calculés par le moteur | texte court en français | affichage seulement |

Panneaux « Agent IA » du parcours entreprise : ils affichent la sortie de `offerToChecklist` sous forme de suggestions cliquables. Le LLM **ne modifie jamais** un score ni un classement.

Fournisseur et modèle sont configurables (`LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`) derrière une petite interface `LlmClient` pour pouvoir changer de fournisseur ou utiliser un modèle local.

---

## 11. Recommandations et retours

### 11.1 Pour le candidat
- **Offres pour mon profil** : liste des offres publiées, triée par compatibilité décroissante, calculée par le même moteur (`total` du candidat pour cette offre). Filtre par domaine. Pour chaque offre : intitulé, entreprise, ville, type (par exemple « Stage PFE »), catégorie, pourcentage de compatibilité, et quelques compétences clés avec ✓ (acquise) ou ✗ (à acquérir), en commençant par les outils indispensables.
- **Si la candidature n'est pas retenue** : page « Pourquoi ? » avec le détail du score, les critères non remplis classés par points perdus (5 maximum), et des pistes concrètes : certifications de tier 1 ou 2 de la catégorie de l'offre que le candidat n'a pas, missions ou outils à acquérir. Liste construite par règles ; le LLM peut seulement reformuler.
- Le candidat voit toujours **son propre score détaillé**, jamais celui des autres.

### 11.2 Pour l'entreprise
Suggestions de mise à jour des critères et des offres, calculées sur les candidatures reçues :
- Un outil indispensable qu'aucun ou presque aucun candidat (moins de 10 %) ne remplit → « critère très rare : envisagez de le passer en souhaitable ».
- Un critère rempli par plus de 90 % des candidats → « critère peu discriminant ».
- Une catégorie dont le poids est élevé mais où presque tous les candidats ont 0 → « révisez la pondération ».
- Distribution des scores affichée sous forme d'histogramme.

---

## 12. Modèle de données (PostgreSQL / Supabase)

Conventions : clés primaires `uuid` générées par `gen_random_uuid()` sauf mention contraire ; colonnes `created_at timestamptz default now()` ; toutes les tables ont la **Row Level Security activée** (section 15). Les identifiants de référence importés depuis des fichiers (`skill_id`, `cert_id`, `etablissement_id`, `issuer_id`) sont des `text`.

```sql
create extension if not exists pgcrypto;

-- Utilisateurs
create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('student','company','admin')),
  full_name text not null,
  email text not null,
  phone text,
  city text,
  created_at timestamptz not null default now()
);

create table consents (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references profiles(id) on delete cascade,
  purpose text not null,            -- ex. 'recruitment_matching'
  policy_version text not null,
  accepted_at timestamptz not null default now()
);

-- Référentiels
create table institutions (
  etablissement_id text primary key,
  nom text not null, nom_ar text, abreviation text,
  type text not null, secteur text, ville text, region text, province text,
  universite_tutelle text, effectif_2023_2024 int, domaine text,
  pertinence_it text check (pertinence_it in ('core','related','')),
  pertinence_finance_gestion text,
  reconnaissance_etat text, site_web text, adresse text, telephone text,
  fiabilite text, source text, notes text
);

create table categories (
  category_id text primary key,     -- les 12 valeurs de la section 7.1
  label_fr text not null, label_en text not null, legacy_group text
);

create table skills (
  skill_id text primary key,        -- 'esco:<uuid>' ou 'custom:<slug>'
  label text not null,
  esco_uri text,
  category_id text references categories(category_id),
  kind text, source text not null check (source in ('esco','custom','user_proposed')),
  tier text,                        -- 'core' | 'extended' (fichier ESCO)
  description text,
  review_status text not null default 'validated' check (review_status in ('validated','pending_review'))
);
create table skill_aliases (
  id uuid primary key default gen_random_uuid(),
  skill_id text not null references skills(skill_id) on delete cascade,
  alias text not null, lang text default 'fr',
  unique (skill_id, alias)
);
create table skill_evidence_rules (
  id uuid primary key default gen_random_uuid(),
  skill_id text not null references skills(skill_id),
  signal_type text not null check (signal_type in ('language','dependency','file','folder','readme_keyword')),
  pattern text not null,            -- ex. 'apache-airflow', 'Dockerfile', 'dags/'
  strength numeric not null default 1.0
);

-- Certifications
create table certification_issuers (
  issuer_id text primary key, name text not null, issuer_type text,
  country text, website text,
  top_for_categories text[] default '{}',   -- catégories où l'émetteur est « de référence »
  verification_method text
);
create table certification_catalog (
  cert_id text primary key,
  issuer_id text not null references certification_issuers(issuer_id),
  name text not null, code text,
  category_id text not null references categories(category_id),
  subcategory text,
  level text check (level in ('fondamental','associate','professionnel','expert','specialite')),
  exam_type text check (exam_type in ('proctored_exam','lab_practical','course_with_assessment','course_only')),
  default_tier int not null default 3 check (default_tier in (1,2,3)),
  status text not null default 'actif' check (status in ('actif','en_retrait','retire','a_venir','a_verifier')),
  review_status text not null default 'validated' check (review_status in ('validated','pending_review')),
  notes text
);
create table certification_aliases (
  id uuid primary key default gen_random_uuid(),
  cert_id text not null references certification_catalog(cert_id) on delete cascade,
  alias text not null, unique (cert_id, alias)
);
create table certification_skills (
  cert_id text references certification_catalog(cert_id) on delete cascade,
  skill_id text references skills(skill_id) on delete cascade,
  primary key (cert_id, skill_id)
);

-- Étudiants
create table student_profiles (
  profile_id uuid primary key references profiles(id) on delete cascade,
  institution_id text references institutions(etablissement_id),
  institution_free_text text,
  study_level text, field text, graduation_year int,
  github_username text, linkedin_url text, completeness int default 0
);
create table student_certifications (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references profiles(id) on delete cascade,
  cert_id text references certification_catalog(cert_id),
  raw_name text not null, raw_issuer text,
  obtained_at date, expires_at date,
  verification_url text,
  verification_status text not null default 'declared'
    check (verification_status in ('declared','link_provided','auto_verified','failed')),
  review_status text not null default 'validated'
    check (review_status in ('validated','pending_review')),
  proposed_category_id text references categories(category_id),
  created_at timestamptz not null default now()
);
create table student_projects (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references profiles(id) on delete cascade,
  name text not null,
  kind text,
  description text,
  role_text text, is_team_project boolean default false,
  source_url text,
  source_type text check (source_type in ('github','gitlab','demo','archive','other')),
  repo_meta jsonb default '{}'::jsonb,
  repo_status text default 'unchecked' check (repo_status in ('unchecked','ok','unreachable','private')),
  declared_skills text[] default '{}',      -- skill_id
  declared_tasks text[] default '{}',       -- task_taxonomy.task_id
  last_analyzed_at timestamptz,
  created_at timestamptz not null default now()
);
create table project_evidence (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references student_projects(id) on delete cascade,
  skill_id text not null references skills(skill_id),
  signal_type text not null, signal_detail text,
  strength numeric not null default 1.0
);
create table mission_taxonomy (mission_id text primary key, label_fr text not null);
create table task_taxonomy (task_id text primary key, label_fr text not null);
create table student_experiences (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references profiles(id) on delete cascade,
  company_name text not null, company_id uuid,
  sector text, position text,
  position_type text check (position_type in ('stage','cdd','cdi','freelance','projet_academique','associatif')),
  start_date date, end_date date,
  missions text[] default '{}'              -- mission_taxonomy.mission_id
);

-- Entreprises et offres
create table companies (
  id uuid primary key default gen_random_uuid(),
  name text not null, city text, sector text, raw_domain text,
  phone text, website text,
  it_probable text, source text,            -- ex. 'feismo_2019' pour la liste importée
  claimed_by uuid references profiles(id),
  verified_by_admin boolean not null default false
);
create table company_members (
  company_id uuid references companies(id) on delete cascade,
  profile_id uuid references profiles(id) on delete cascade,
  member_role text default 'recruiter',
  primary key (company_id, profile_id)
);
create table pfe_offers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  created_by uuid not null references profiles(id),
  slug text unique not null,
  title text not null, description text, city text,
  duration_months int, start_date date, positions int default 1,
  domain_category_id text references categories(category_id),
  status text not null default 'draft' check (status in ('draft','published','closed')),
  published_at timestamptz, created_at timestamptz not null default now()
);
create table offer_weights (
  offer_id uuid primary key references pfe_offers(id) on delete cascade,
  w_projects numeric not null, w_certifications numeric not null, w_experiences numeric not null,
  check (w_projects + w_certifications + w_experiences = 100)
);
create table offer_cert_settings (
  offer_id uuid primary key references pfe_offers(id) on delete cascade,
  cap_points numeric not null default 10,
  max_certs_per_category int not null default 2,
  expired_factor numeric not null default 0.5
);
create table offer_cert_rules (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references pfe_offers(id) on delete cascade,
  category_id text not null references categories(category_id),
  tier int not null check (tier in (1,2,3)),
  points numeric not null,                  -- défaut 5 / 3 / 1
  issuer_id text references certification_issuers(issuer_id),
  cert_id text references certification_catalog(cert_id)
);
create table offer_experience_rules (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references pfe_offers(id) on delete cascade,
  criterion text not null check (criterion in ('duration','position_type','sector','mission')),
  value text not null,                      -- ex. 'over_24m' | 'stage' | 'logistique' | mission_id
  points numeric not null
);
create table offer_project_rules (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references pfe_offers(id) on delete cascade,
  criterion text not null check (criterion in ('required_tool','desired_tool','task','reliability_signal')),
  skill_id text references skills(skill_id),
  value text,                               -- task_id ou 'public_link' | 'active_repo' | 'role_specified'
  points numeric not null
);

-- Candidatures et scores
create table applications (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references pfe_offers(id) on delete cascade,
  student_id uuid not null references profiles(id) on delete cascade,
  status text not null default 'submitted'
    check (status in ('submitted','shortlisted','interview','rejected','accepted')),
  created_at timestamptz not null default now(),
  unique (offer_id, student_id)
);
create table score_results (
  id uuid primary key default gen_random_uuid(),
  application_id uuid references applications(id) on delete cascade,
  offer_id uuid not null references pfe_offers(id) on delete cascade,
  student_id uuid not null references profiles(id) on delete cascade,
  engine_version text not null,
  total numeric not null, s_projects numeric, s_certifications numeric, s_experiences numeric,
  breakdown jsonb not null,                 -- détail critère par critère (section 8)
  computed_at timestamptz not null default now()
);
create table human_decisions (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references applications(id) on delete cascade,
  decided_by uuid not null references profiles(id),
  decision text not null, reason text,
  created_at timestamptz not null default now()
);

-- Technique
create table audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid, action text not null, entity text, entity_id text,
  payload jsonb, created_at timestamptz not null default now()
);
create table llm_cache (
  cache_key text primary key, function_name text not null,
  output jsonb not null, created_at timestamptz not null default now()
);
create table app_config (key text primary key, value jsonb not null);
```

---

## 13. Données à importer

### 13.1 Fichiers disponibles au moment de la rédaction
| Fichier | Contenu | Statut |
|---|---|---|
| `esco_skills_it_finance_fr.csv` | 1 502 compétences ESCO filtrées (informatique, finance et gestion). Colonnes : `esco_uri, label, skill_type, reuse_level, domain, tier (core/extended), group_code, group_label, aliases ("a | b"), description` | prêt. Importer d'abord uniquement `tier = core` (477 lignes) |
| `tech_skills_custom.csv` | 167 compétences tech modernes avec alias FR/EN. Colonnes : `skill_id, label, category, kind, aliases, esco_equivalent_label` | prêt, mais sa colonne `category` utilise les 6 anciennes catégories. Une version `v2` avec les 12 catégories est à livrer avec le catalogue de certifications ; **ne pas importer avant** |
| `etablissements_maroc.csv` | 399 établissements (universités publiques, grandes écoles, écoles privées reconnues, CPGE, BTS, écoles de codage). Colonnes identiques à la table `institutions` | prêt |
| `etablissements_it_prioritaires.csv` | extrait de 111 établissements `pertinence_it` = core ou related | prêt |
| `entreprises_maroc_brut.csv` | 1 006 entreprises extraites d'un PDF de 2019. Colonnes : `entreprise, ville, abreviation, domaine_brut, tel, it_probable, ville_manquante, page` | prêt mais **données anciennes et partielles** |
| Catalogue de certifications (`certification_issuers.csv`, `certification_catalog.csv`, `certification_categories.csv`) | émetteurs, certifications, catégories | **en cours de préparation**. Il respectera exactement les tables `certification_issuers` et `certification_catalog` de la section 12, plus une colonne `skills` (étiquettes séparées par `|`) et `aliases` (séparés par `|`) |
| Offres PFE marocaines (≈ 20) | issues des PDF du porteur du projet | à préparer : colonnes `title, company, city, duration_months, description, required_tools, desired_tools, tasks, suggested_categories` |
| Profils de test (15 à 20) | étudiants volontaires | à collecter avec accord écrit |

### 13.2 Règles d'import
- **Compétences ESCO** : `skill_id = 'esco:' + dernier segment de l'URI`. Les alias (séparés par ` | `) vont dans `skill_aliases`. Supprimer les doublons exacts. Ne pas importer les lignes `tier = extended` pour l'instant.
- **Compétences custom** : `skill_id = 'custom:' + slug`. Si `esco_equivalent_label` correspond à un `label` ESCO déjà importé, **ne pas créer de doublon** : ajouter les alias de la ligne custom à la compétence ESCO.
- **Établissements** : insérer tels quels. Dans les listes d'inscription des étudiants, afficher par défaut les types `etablissement_universitaire`, `formation_cadres`, `ecole_privee_reconnue`, `composante_ecole`, `ecole_codage` ; les types `cpge_*` et `bts_public` apparaissent quand le niveau d'études correspond. Trier avec `pertinence_it = core` en premier.
- **Entreprises** : insérer dans `companies` avec `source = 'feismo_2019'`, `verified_by_admin = false`. Elles servent **seulement à l'autocomplétion** ; ne jamais afficher publiquement leur téléphone ni les présenter comme vérifiées. Une entreprise devient « revendiquée » quand un RH s'inscrit et que l'admin valide.
- **Catalogue de certifications** : `certification_aliases` et `certification_skills` sont remplies à partir des colonnes `aliases` et `skills`. Toute étiquette de compétence inconnue est signalée dans un rapport d'import, pas créée silencieusement.
- Chaque import est **idempotent** (peut être relancé sans doublons) et écrit un rapport (lignes insérées, ignorées, en erreur).

### 13.3 Listes d'amorçage à créer
`categories` (12 lignes de la section 7.1), `mission_taxonomy`, `task_taxonomy`, `skill_evidence_rules` (au moins 40 règles : Python, SQL, Docker, Airflow, Spark, Git, CI/CD, pandas, React, Node.js, Java, etc.), liste des villes marocaines, liste des secteurs (banque, assurance, télécom, logistique, industrie, énergie, conseil, services numériques, santé, éducation, agroalimentaire, commerce, administration).

---

## 14. Pages et routes

| Route | Rôle | Contenu |
|---|---|---|
| `/` | public | Présentation, deux boutons (étudiant, entreprise) |
| `/offres` et `/offres/[slug]` | public | Offres publiées, balisage JSON-LD `JobPosting`, bouton « copier le texte » |
| `/login`, `/auth/callback` | public | Connexion GitHub (étudiants) et email (entreprises) |
| `/consent` | connecté | Consentement (section 15) |
| `/student/profile/[step]` | student | Les 4 étapes du profil (`step` de 1 à 4) |
| `/student/offers` | student | Offres recommandées avec compatibilité et ✓/✗ |
| `/student/offers/[id]` | student | Détail de l'offre, bouton « postuler », score détaillé |
| `/student/applications` | student | Mes candidatures, statuts, « pourquoi ? » pour chaque refus |
| `/company/onboarding` | company | Création ou revendication d'une entreprise |
| `/company/offers/new` | company | Assistant en 5 étapes (section 6) avec panneaux Agent IA |
| `/company/offers/[id]` | company | Résumé, critères, pondérations, bouton publier |
| `/company/offers/[id]/candidates` | company | Liste classée, filtres, barres empilées par catégorie |
| `/company/offers/[id]/candidates/[appId]` | company | Détail du score critère par critère, preuves, actions humaines |
| `/company/offers/[id]/insights` | company | Suggestions de mise à jour (11.2), histogramme |
| `/admin/certifications` | admin | File de validation (confirmer ou corriger catégorie, niveau, tier, compétences en un clic) |
| `/admin/skills` | admin | Compétences et alias, file des compétences inconnues |
| `/admin/institutions`, `/admin/companies` | admin | Établissements et entreprises à valider |
| `/settings/privacy` | connecté | Exporter ou supprimer ses données |

Composants à factoriser : formulaire en étapes avec sauvegarde, pastille de catégorie, tableau de niveaux (tiers) avec glisser-déposer, barre de score empilée (projets / certifications / expériences), puce ✓/✗, panneau Agent IA, bannière « Mode test ».

---

## 15. Sécurité, accès et vie privée

### 15.1 Row Level Security (principe)
- `student` : lit et écrit **uniquement ses propres** lignes (`student_*`, `applications`, `consents`).
- `company` : lit les profils et projets **uniquement des candidats qui ont postulé à ses offres** ; écrit seulement ses offres et leurs règles.
- `admin` : lecture globale, écriture sur les référentiels et les files de validation.
- Les tables de référence (`skills`, `categories`, `certification_*`, `institutions`) sont en lecture publique, écriture admin.
- La clé `SUPABASE_SERVICE_ROLE_KEY` n'est utilisée que dans du code serveur (routes API, tâches d'import), jamais dans le navigateur.

### 15.2 Vie privée (loi marocaine 09-08, CNDP)
- Écran de consentement à l'inscription : finalité (mise en relation et classement pour des PFE), données collectées, destinataires (entreprises auxquelles le candidat postule), durée de conservation, droits d'accès, de rectification et de suppression.
- Minimisation : ne pas demander de CIN, de date de naissance, de photo, de situation familiale.
- GitHub : demander seulement les permissions `read:user` et `user:email`. Analyser **uniquement des dépôts publics**. Ne pas conserver le jeton d'accès de l'utilisateur au-delà de la session.
- Droit à l'effacement : bouton « supprimer mon compte » qui efface le profil et toutes les données liées (cascade), et anonymise les journaux.
- Aucune donnée personnelle envoyée à un LLM (section 10).
- Journal d'audit des décisions humaines et des changements de critères.
- Ce document n'est pas un avis juridique : faire valider par un juriste les obligations de déclaration ou d'autorisation auprès de la CNDP avant un lancement public.

### 15.3 Sécurité applicative
Validation de toutes les entrées côté serveur (zod), limitation de débit sur les routes d'analyse GitHub et de vérification, protection CSRF et en-têtes de sécurité par défaut de Next.js, aucun secret dans le dépôt (`.env` ignoré par Git), sauvegardes Supabase activées.

---

## 16. Pile technique, variables d'environnement, structure

### 16.1 Pile
Next.js (App Router) + TypeScript, Tailwind CSS, Supabase (PostgreSQL, Auth, Row Level Security, Storage), zod pour les schémas, Vitest pour les tests, déploiement sur Vercel. Appels GitHub avec Octokit. LLM derrière une interface `LlmClient` configurable.

### 16.2 Variables d'environnement (noms seulement, jamais de valeurs)
```
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY          # serveur uniquement
GITHUB_TOKEN                       # lecture seule, dépôts publics
LLM_PROVIDER                       # ex. gemini | anthropic | ollama
LLM_MODEL
LLM_API_KEY
VERIFICATION_ENABLED               # false en phase de test, true en final
APP_BASE_URL
```
L'authentification GitHub (identifiant et secret de l'application OAuth) est configurée **dans Supabase** (Authentication → Providers → GitHub), pas dans le code de l'application.

### 16.3 Structure du dépôt
```
/src
  /app                  pages et routes API
  /components
  /lib
    /scoring            moteur de score (fonctions pures) + tests
    /github             extraction de signaux d'un dépôt
    /verification       lecture des liens de badges (mode final)
    /llm                client + fonctions section 10
    /import             scripts d'import idempotents
    /supabase           clients navigateur et serveur
  /types
/supabase
  /migrations           SQL de la section 12
  /seed                 listes d'amorçage (13.3)
/data                   fichiers CSV de la section 13 (sans données personnelles)
/tests
```

---

## 17. Phases de construction et critères d'acceptation

Pour chaque phase : écrire le code, les tests, puis **s'arrêter** et attendre la validation.

**Phase 0 : fondations.** Projet Next.js, connexion à Supabase, variables d'environnement, intégration continue minimale.
*Acceptation* : l'application démarre ; une page affiche l'état de connexion à la base.

**Phase 1 : schéma, authentification, imports.** Migrations de la section 12, RLS, connexion GitHub (étudiants) et email (entreprises), écran de consentement, scripts d'import des fichiers de la section 13 (hors catalogue de certifications), listes d'amorçage.
*Acceptation* : un étudiant peut se connecter avec GitHub ; les compétences, établissements et entreprises sont importés sans doublon avec un rapport ; un étudiant ne peut lire aucune ligne d'un autre étudiant (test RLS automatisé).

**Phase 2 : profil étudiant et extracteur GitHub.** Étapes 1, 3 et 4 du profil (étape 2 en phase 3), analyse d'un dépôt, preuves enregistrées, indicateur de complétude.
*Acceptation* : en collant l'URL d'un dépôt public contenant `requirements.txt` et `Dockerfile`, le profil affiche Python et Docker comme prouvés ; un dépôt inexistant donne un état `unreachable` sans erreur bloquante.

**Phase 3 : certifications et administration.** Import du catalogue, autocomplétion, classement automatique, appel `classifyCertification` pour les certifications inconnues, file de validation admin, champ de lien de badge optionnel.
*Acceptation* : « AWS Certified Cloud Practitioner » est classée automatiquement en `cloud`, niveau `fondamental` ; « Certification Inventée XYZ » passe en `pending_review` ; l'admin la valide en un clic ; deux saisies du même nom ne déclenchent qu'un seul appel LLM (cache).

**Phase 4 : offres, critères et moteur de score.** Assistant en 5 étapes, pondérations (somme 100), fonction de score, tests unitaires.
*Acceptation* : l'exemple de la section 8.6 donne exactement 74,47 (affiché 74,5) ; au moins 20 tests couvrent les cas limites de la section 8.7.

**Phase 5 : côté entreprise.** Liste classée avec barres empilées, détail critère par critère, filtres, actions humaines journalisées, recalcul après modification des règles.
*Acceptation* : changer une pondération recalcule le classement ; aucune action automatique ne refuse une candidature.

**Phase 6 : recommandations et retours.** Offres recommandées avec ✓/✗, page « Pourquoi ? », suggestions pour l'entreprise (11.2).
*Acceptation* : pour un candidat de test, les offres sont triées par compatibilité ; un refus affiche au plus 5 pistes, classées par points perdus.

**Phase 7 : finition et démo.** Données de démonstration, pages publiques d'offres avec JSON-LD, suppression de compte, bannière du mode test, relecture sécurité.
*Acceptation* : parcours complet de démonstration en moins de 5 minutes ; suppression de compte efface toutes les données liées.

---

## 18. Données et scénarios de démonstration

- 20 offres PFE marocaines (entreprises réelles de la liste, offres saisies à la main, marquées « démonstration »).
- 15 à 20 profils de test (avec accord) couvrant : GitHub riche, GitHub vide, certifications nombreuses, aucune certification, expérience longue, aucun stage.
- **Trois cas de référence du moteur** à écrire en tests : (1) l'exemple 8.6 ; (2) un candidat sans aucune preuve → score 0 mais présent dans la liste ; (3) un candidat identique avec `VERIFICATION_ENABLED=true` et preuves seulement déclarées → score réduit selon 8.2.
- **Jeu de vérité** : pour 3 ou 4 offres, le porteur du projet classe à la main les 3 meilleurs profils ; on compare avec le classement du système et on règle les poids en cas d'écart.

---

## 19. Décisions ouvertes (valeurs par défaut en attendant)

| Question | Valeur par défaut utilisée |
|---|---|
| Pondérations par défaut d'un PFE | Projets 45, Certifications 35, Expériences 20 |
| Plafond de points des certifications | 10 par offre |
| Nombre de certifications comptées par catégorie | 2 |
| Facteur pour une certification expirée | 0,5 |
| Seuil « dépôt actif » | dernier push dans les 180 jours et au moins 5 commits |
| Multiplicateurs de preuve en mode final | 1,0 / 0,6 / 0,3 / 0 |
| Établissement dans le score | non (affiché, jamais noté) |
| Mode anonymisé | disponible, désactivé par défaut |
| Points pour type de poste et secteur d'expérience | 0 |
| Langue de l'interface | français seulement en v1 |
| Fournisseur du LLM | à choisir (Gemini en offre gratuite, ou un fournisseur payant, ou un modèle local) |
| Hébergement des données | Supabase (région Europe) ; vérifier l'adéquation avec les exigences de la CNDP |

---

## 20. Glossaire

- **ATS** : Applicant Tracking System, logiciel de suivi des candidatures.
- **PFE** : projet de fin d'études, stage de fin de cycle ingénieur ou master.
- **RH** : ressources humaines ; ici, la personne qui publie l'offre, aidée de son équipe d'ingénieurs.
- **Tier / niveau de points** : classement d'une certification ou d'un émetteur en niveau 1, 2 ou 3 (5, 3 ou 1 point par défaut).
- **Preuve (evidence)** : élément vérifiable qui justifie une compétence (dépendance dans un fichier, badge vérifié...).
- **ESCO** : classification européenne des compétences, métiers et qualifications, utilisée comme dictionnaire de compétences.
- **Alias** : autre nom d'une même compétence (« Postgres » pour « PostgreSQL »).
- **Embeddings** : représentation numérique d'un texte pour mesurer sa ressemblance avec un autre ; volontairement **non utilisée** dans ce projet.
- **Open Badges / Credly** : standard et plateforme de badges numériques vérifiables.
- **RLS** : Row Level Security, règles d'accès au niveau de chaque ligne dans PostgreSQL.
- **CNDP** : Commission nationale de contrôle de la protection des données à caractère personnel (Maroc), qui applique la loi 09-08.
