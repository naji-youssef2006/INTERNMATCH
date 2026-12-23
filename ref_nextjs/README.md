# PFE Match

Spécification : `PFE_MATCH_SPECIFICATION.md`. État : phases 0 et 1.

## Démarrage

```powershell
npm install
copy .env.example .env      # puis remplir (déjà fait en local)
npm run db:bundle           # génère supabase/bundle.sql (migrations + seeds)
# -> coller supabase/bundle.sql dans Supabase > SQL Editor > Run
#    (ou renseigner SUPABASE_DB_URL puis : npm run db:migrate)
npm run db:check            # vérifie les tables
npm run import:all          # établissements, entreprises, compétences, règles de preuve
npm test                    # tests unitaires + test RLS (contre Supabase)
npm run dev                 # http://localhost:3000 , état : /status
```

## Phase 2 : profil étudiant et extracteur GitHub

- Profil : `/student/profile/1` à `/4` (étape 2 = phase 3), complétude affichée.
- Analyse d'un dépôt public à l'enregistrement d'un projet GitHub (cache 24 h, 10 analyses/heure/étudiant).
- Diagnostic sans écriture en base : `npm run github:analyze -- https://github.com/owner/repo`
- Après le SQL de la phase 2 : `npm run import:evidence-rules` (règles de preuve sur les compétences tech amorcées).

## Phase 7 : démonstration (parcours en moins de 5 minutes)

```powershell
npm run demo:seed     # DEMO_PASSWORD dans .env ; recrée 20 offres « Démonstration » et 15 profils
npm run demo:reset    # supprime les comptes @demo.pfematch.invalid et les offres demo-*
```

1. `/offres` : offres publiques (JSON-LD JobPosting, « copier le texte de l'offre »).
2. Connexion `etudiant-1@demo.pfematch.invalid` : `/student/offers` triées par compatibilité (✓/✗),
   puis `/student/applications` et « Pourquoi ? » sur une candidature non retenue.
3. Connexion `rh-1@demo.pfematch.invalid` : offre → « Candidats classés » (barres, filtres, anonymisation)
   → détail critère par critère → décision humaine ; étape 5 : changer une pondération recalcule le classement ;
   « Suggestions » : histogramme et conseils.
4. `/settings/privacy` : export JSON et suppression du compte (efface toutes les données liées).

## Relecture sécurité (phase 7)

- Clé service côté serveur uniquement (`server-only`, scripts). Secrets dans `.env` (ignoré par Git).
- RLS sur toutes les tables, testée : isolement des étudiants, entreprises limitées à leurs candidats,
  champs calculés (preuves, statut de revue, complétude, score) non modifiables par l'utilisateur.
- Rôle attribué côté serveur ; admins créés à la main. Entrées validées par zod ; redirections internes seulement ;
  JSON-LD échappé. Analyse GitHub limitée en débit, dépôts publics seulement, jeton utilisateur non conservé.
- Aucune donnée personnelle envoyée au LLM ; le LLM ne note jamais ; aucun rejet automatique.
- En-têtes : nosniff, X-Frame-Options DENY, Referrer-Policy, Permissions-Policy, HSTS, COOP.
- Avant un lancement public : CSP avec nonce, limitation de débit partagée, validation juridique CNDP,
  sauvegardes Supabase activées.

## Configuration Supabase (une fois)

- Authentication > URL Configuration : Site URL `http://localhost:3000`, Redirect URLs `http://localhost:3000/auth/callback`.
- Authentication > Providers > GitHub : activé, avec le Client ID / Secret de l'application OAuth GitHub.
  Callback de l'application GitHub : `https://<project-ref>.supabase.co/auth/v1/callback`.
- Authentication > Providers > Email : activé (lien magique et mot de passe).
- Créer un admin : `update public.profiles set role = 'admin' where email = '...';`

## Rôles

À l'inscription, un déclencheur crée le profil : GitHub => `student`, email => `company`.
Le rôle n'est pas modifiable par l'utilisateur (privilèges de colonnes).

## Structure

- `supabase/migrations` : schéma (0001), RLS (0002), création du profil (0003)
- `supabase/seed` : catégories, missions, tâches, paramètres par défaut (`app_config`), règles de preuve (CSV)
- `src/lib/import` : imports idempotents (fonctions pures testées + couche base)
- `scripts/` : migrate, bundle, db-check, import
- `tests/` : imports, redirections, RLS
- Rapports d'import : `reports/import-*.json` (non versionnés)
