# AI_RULES.md — Règles de développement PFE-MATCH

Référence centrale, modifiable à la main.

## 1. Lecture obligatoire
- À chaque nouvelle demande ou modification de code, relire ce fichier EN ENTIER avant d'agir, puis appliquer les règles à jour.
- Ne jamais modifier `AI_RULES.md` sans demande explicite de l'utilisateur.

## 2. Stack & architecture
- Next.js (App Router). Avant d'écrire du code Next.js, lire le guide concerné dans `node_modules/next/dist/docs/` (voir `AGENTS.md`).
- TypeScript strict : pas de `any` injustifié, pas de `@ts-ignore`.
- Supabase : PostgreSQL, auth, RLS. Toute table exposée a ses politiques RLS. Aucune écriture en base depuis l'assistant sans demande explicite.
- Tests : Vitest.
- Cascade multi-LLM (Gemini, Groq, Mistral, OpenRouter) : ne jamais casser le fallback ni le multi-provider. Un échec LLM doit toujours se terminer par un repli local, avec un motif lisible.

## 3. Sécurité & variables d'environnement
- Jamais de vraie clé API ou de secret dans le code, les tests, les logs ou `.env.example` (valeurs factices uniquement).
- Jamais de `localhost` en dur dans les URLs de production / déploiement : passer par les variables d'environnement (ex. `APP_BASE_URL`).
- Respecter les noms de variables attendus par le déploiement cloud ; ne pas les renommer sans le signaler.
- Valider les entrées aux frontières (zod) ; requêtes paramétrées.

## 4. Workflow & qualité
- Plan court avant tout changement important.
- Après modification de code : `npx tsc --noEmit` et les tests Vitest pertinents.
- Expliquer brièvement les choix et leurs impacts.
- Pas de refactor ni de fonctionnalité non demandés.

## 5. Mes règles personnalisées (à éditer à la main)
<!-- Ajoute tes règles ci-dessous. -->
-FastAPI + Jinja2 + HTMX + Supabase + pytest (objectif ~90 % Python, pas de gros JS/CSS locaux)
