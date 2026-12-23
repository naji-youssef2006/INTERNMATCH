/**
 * Détection pure des compétences prouvées par un dépôt, à partir des règles skill_evidence_rules.
 * Union des preuves : une compétence n'apparaît qu'une fois, avec la meilleure preuve.
 */
import { extractDependencies, type DepFile } from "./deps";

export type SignalType = "language" | "dependency" | "file" | "folder" | "readme_keyword";

export type EvidenceRule = { skill_id: string; signal_type: SignalType; pattern: string; strength: number };

export type RepoSnapshot = {
  languages: Record<string, number>;
  paths: string[];          // tous les chemins de l'arborescence (fichiers)
  files: DepFile[];         // contenus lus (fichiers de dépendances)
  readme: string | null;
};

export type Evidence = { skill_id: string; signal_type: SignalType; signal_detail: string; strength: number };

const lower = (s: string) => s.toLowerCase();
const basename = (p: string) => p.split("/").pop() ?? p;

function matchFile(pattern: string, paths: string[]): string | null {
  const pat = lower(pattern);
  if (pat.startsWith("*.")) {
    const ext = pat.slice(1);
    return paths.find((p) => lower(p).endsWith(ext)) ?? null;
  }
  return paths.find((p) => lower(basename(p)) === pat) ?? null;
}

function matchFolder(pattern: string, paths: string[]): string | null {
  const pat = lower(pattern.replace(/\/?$/, "/"));
  const hit = paths.find((p) => {
    const lp = lower(p);
    return lp.startsWith(pat) || lp.includes("/" + pat);
  });
  return hit ? pattern : null;
}

function matchDependency(pattern: string, deps: Map<string, string>): [string, string] | null {
  const pat = lower(pattern);
  for (const [dep, file] of deps) {
    if (dep === pat || dep.startsWith(pat + "-")) return [dep, file];
  }
  return null;
}

function matchReadme(pattern: string, readme: string | null): boolean {
  if (!readme) return false;
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu").test(readme);
}

export function detectEvidence(snapshot: RepoSnapshot, rules: EvidenceRule[]): Evidence[] {
  const deps = extractDependencies(snapshot.files);
  const langs = new Map(Object.keys(snapshot.languages).map((l) => [lower(l), l]));
  const best = new Map<string, Evidence>();

  for (const r of rules) {
    let detail: string | null = null;
    switch (r.signal_type) {
      case "language": {
        const l = langs.get(lower(r.pattern));
        if (l) detail = `langage ${l} détecté par GitHub`;
        break;
      }
      case "dependency": {
        const m = matchDependency(r.pattern, deps);
        if (m) detail = `dépendance ${m[0]} trouvée dans ${m[1]}`;
        break;
      }
      case "file": {
        const p = matchFile(r.pattern, snapshot.paths);
        if (p) detail = `fichier ${p}`;
        break;
      }
      case "folder": {
        const p = matchFolder(r.pattern, snapshot.paths);
        if (p) detail = `dossier ${p}`;
        break;
      }
      case "readme_keyword":
        if (matchReadme(r.pattern, snapshot.readme)) detail = `mot-clé « ${r.pattern} » dans le README`;
        break;
    }
    if (!detail) continue;
    const prev = best.get(r.skill_id);
    if (!prev || r.strength > prev.strength) {
      best.set(r.skill_id, { skill_id: r.skill_id, signal_type: r.signal_type, signal_detail: detail, strength: r.strength });
    }
  }
  return [...best.values()].sort((a, b) => a.skill_id.localeCompare(b.skill_id));
}
