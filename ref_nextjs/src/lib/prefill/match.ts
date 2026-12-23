/** Rapprochement par dictionnaire (identifiants + alias), jamais par similarité de texte (principe 1). Pur. */
import { normalizeKey } from "../import/normalize";

export type SkillEntry = { skill_id: string; label: string; aliases: string[] };
export type PrefillDictionary = {
  skills: SkillEntry[];
  tasks: { id: string; label: string }[];
  cities: string[];
  institutions: { id: string; nom: string; abreviation: string | null }[];
  certs: { cert_id: string; name: string; code: string | null; aliases: string[] }[];
};

/** Mots courants en français homonymes d'outils : ignorés sauf forme technique explicite (ex. « vue.js »). */
const AMBIGUOUS = new Set(["vue", "go", "express", "node", "rest", "spring", "flask", "jest", "c", "r"]);
const clean = (s: string) => normalizeKey(s).replace(/[^\p{L}\p{N}+#./]+/gu, " ").replace(/\s+/g, " ").trim();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function prepareText(text: string): string {
  return ` ${clean(text)} `;
}

export function containsTerm(prepared: string, term: string): boolean {
  const t = clean(term);
  if (t.length < 2 || AMBIGUOUS.has(t)) return false;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}+#])${esc(t)}(?:$|[^\\p{L}\\p{N}+#])`, "u").test(prepared);
}

/** Compétences citées, dans l'ordre du dictionnaire (déterministe). */
export function findSkills(text: string, skills: SkillEntry[]): string[] {
  const p = prepareText(text);
  return skills.filter((s) => [s.label, ...s.aliases].some((n) => containsTerm(p, n))).map((s) => s.skill_id);
}

/** Ville citée le plus tôt dans le texte. */
export function findCity(text: string, cities: string[]): string | null {
  const p = prepareText(text);
  let best: { city: string; at: number } | null = null;
  for (const c of cities) {
    if (c === "Autre") continue;
    const m = new RegExp(`(?:^|[^\\p{L}])${esc(clean(c))}(?:$|[^\\p{L}])`, "u").exec(p);
    if (m && (!best || m.index < best.at)) best = { city: c, at: m.index };
  }
  return best?.city ?? null;
}

/** Tâches / missions (identifiants mission_taxonomy) détectées par mots-clés. */
const TASK_PATTERNS: Record<string, RegExp> = {
  build_pipelines: /pipeline|\betl\b|\belt\b|ingestion/,
  develop_code: /developp|\bcoder\b|programm|developpement/,
  design_architecture: /architect|concevoir|conception/,
  clean_data: /nettoy|qualite des donnees|preparation des donnees/,
  create_dashboards: /dashboard|tableaux? de bord|reporting/,
  deploy_cloud: /deploi|deploy|mise en production/,
  administer_systems: /administr/,
  configure_networks: /reseau|network/,
  test_qa: /\btests?\b|qualite logicielle|\bqa\b/,
  analyze_security: /securite|vulnerab|pentest/,
  manage_project: /gestion de projet|chef de projet|scrum|agile/,
  user_support: /support|assistance utilisateur/,
};
export function findTasks(text: string, known: string[]): string[] {
  const n = normalizeKey(text);
  return Object.keys(TASK_PATTERNS).filter((id) => known.includes(id) && TASK_PATTERNS[id].test(n));
}
