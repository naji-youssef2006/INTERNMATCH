/**
 * Extraction des signaux d'un dépôt GitHub public (section 9.3).
 * Le client GitHub est injecté (interface GitHubApi) : testable sans réseau.
 * Aucune erreur n'est bloquante : tout échec donne repo_status = 'unreachable'.
 */
import { isDependencyFile } from "./deps";
import { detectEvidence, type Evidence, type EvidenceRule, type RepoSnapshot } from "./detect";
import { canonicalGitHubUrl, parseGitHubUrl } from "./url";

export const README_MAX_BYTES = 20 * 1024;
export const DEP_FILE_MAX_BYTES = 100 * 1024;
export const MAX_DEP_FILES = 15;
export const MAX_TREE_PATHS = 20_000;
export const ANALYSIS_CACHE_HOURS = 24;

export type RepoInfo = {
  private: boolean; fork: boolean; archived: boolean; pushed_at: string | null;
  stargazers_count: number; default_branch: string; html_url: string;
};
export type TreeEntry = { path: string; type: string; sha: string; size?: number };

/** Erreur HTTP de l'API GitHub (404, 403, 429...). */
export class GitHubHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface GitHubApi {
  getRepo(owner: string, repo: string): Promise<RepoInfo>;
  getLanguages(owner: string, repo: string): Promise<Record<string, number>>;
  /** Nombre total de commits et date du dernier commit (0 / null si dépôt vide). */
  getCommitStats(owner: string, repo: string): Promise<{ count: number; lastCommitAt: string | null }>;
  getContributorsCount(owner: string, repo: string): Promise<number>;
  getTree(owner: string, repo: string, ref: string): Promise<{ entries: TreeEntry[]; truncated: boolean }>;
  getBlobText(owner: string, repo: string, sha: string): Promise<string>;
}

export type RepoMeta = {
  url: string; analyzed_at: string;
  private?: boolean; fork?: boolean; archived?: boolean; pushed_at?: string | null; stars?: number;
  languages?: Record<string, number>; commits_count?: number; last_commit_at?: string | null;
  contributors_count?: number; files_count?: number; tree_truncated?: boolean;
  has_tests?: boolean; has_dags?: boolean; has_notebooks?: boolean; has_workflows?: boolean;
  readme_excerpt_bytes?: number; files_read?: string[];
  error?: string;
};

export type AnalysisResult = {
  status: "ok" | "unreachable" | "private";
  meta: RepoMeta;
  evidence: Evidence[];
};

function describeError(e: unknown): string {
  if (e instanceof GitHubHttpError) {
    if (e.status === 404) return "dépôt introuvable ou privé";
    if (e.status === 403 || e.status === 429) return "limite de requêtes GitHub atteinte";
    return `erreur GitHub ${e.status}`;
  }
  return "erreur réseau";
}

const hasFolder = (paths: string[], folder: string) =>
  paths.some((p) => p.toLowerCase().startsWith(folder) || p.toLowerCase().includes("/" + folder));

export async function analyzeRepository(
  url: string,
  api: GitHubApi,
  rules: EvidenceRule[],
  now: Date = new Date(),
): Promise<AnalysisResult> {
  const parsed = parseGitHubUrl(url);
  const analyzed_at = now.toISOString();
  if (!parsed) return { status: "unreachable", meta: { url, analyzed_at, error: "URL GitHub invalide" }, evidence: [] };
  const { owner, repo } = parsed;
  const canonical = canonicalGitHubUrl(owner, repo);

  let info: RepoInfo;
  try {
    info = await api.getRepo(owner, repo);
  } catch (e) {
    return { status: "unreachable", meta: { url: canonical, analyzed_at, error: describeError(e) }, evidence: [] };
  }
  // Uniquement les dépôts publics (section 15.2).
  if (info.private) {
    return { status: "private", meta: { url: canonical, analyzed_at, private: true }, evidence: [] };
  }

  try {
    const [languages, commits, contributors, tree] = await Promise.all([
      api.getLanguages(owner, repo),
      api.getCommitStats(owner, repo).catch(() => ({ count: 0, lastCommitAt: null })),
      api.getContributorsCount(owner, repo).catch(() => 0),
      api.getTree(owner, repo, info.default_branch).catch((e) => {
        if (e instanceof GitHubHttpError && e.status === 409) return { entries: [], truncated: false }; // dépôt vide
        throw e;
      }),
    ]);

    const blobs = tree.entries.filter((e) => e.type === "blob").slice(0, MAX_TREE_PATHS);
    const paths = blobs.map((b) => b.path);

    // Fichiers de dépendances : les moins profonds d'abord, taille limitée.
    const depEntries = blobs
      .filter((b) => isDependencyFile(b.path) && (b.size ?? 0) <= DEP_FILE_MAX_BYTES)
      .sort((a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path))
      .slice(0, MAX_DEP_FILES);
    const readmeEntry = blobs
      .filter((b) => /^readme(\.md|\.markdown|\.txt)?$/i.test(b.path))
      .sort((a, b) => a.path.length - b.path.length)[0];

    const files = (
      await Promise.all(
        depEntries.map(async (e) => {
          try {
            return { path: e.path, content: await api.getBlobText(owner, repo, e.sha) };
          } catch {
            return null;
          }
        }),
      )
    ).filter((f): f is { path: string; content: string } => f !== null);

    let readme: string | null = null;
    if (readmeEntry) {
      try {
        readme = (await api.getBlobText(owner, repo, readmeEntry.sha)).slice(0, README_MAX_BYTES);
      } catch {
        readme = null;
      }
    }

    const snapshot: RepoSnapshot = { languages, paths, files, readme };
    const meta: RepoMeta = {
      url: canonical,
      analyzed_at,
      private: false,
      fork: info.fork,
      archived: info.archived,
      pushed_at: info.pushed_at,
      stars: info.stargazers_count,
      languages,
      commits_count: commits.count,
      last_commit_at: commits.lastCommitAt,
      contributors_count: contributors,
      files_count: paths.length,
      tree_truncated: tree.truncated,
      has_tests: hasFolder(paths, "tests/") || hasFolder(paths, "test/"),
      has_dags: hasFolder(paths, "dags/"),
      has_notebooks: hasFolder(paths, "notebooks/") || paths.some((p) => p.endsWith(".ipynb")),
      has_workflows: hasFolder(paths, ".github/workflows/"),
      readme_excerpt_bytes: readme?.length ?? 0,
      files_read: files.map((f) => f.path),
    };
    return { status: "ok", meta, evidence: detectEvidence(snapshot, rules) };
  } catch (e) {
    return { status: "unreachable", meta: { url: canonical, analyzed_at, error: describeError(e) }, evidence: [] };
  }
}

/** Le résultat en cache (24 h) est-il encore valable pour cette URL ? */
export function isCacheFresh(
  lastAnalyzedAt: string | null | undefined,
  meta: { url?: string } | null | undefined,
  url: string,
  now: Date = new Date(),
): boolean {
  if (!lastAnalyzedAt || !meta?.url) return false;
  const parsed = parseGitHubUrl(url);
  if (!parsed || canonicalGitHubUrl(parsed.owner, parsed.repo) !== meta.url) return false;
  return now.getTime() - new Date(lastAnalyzedAt).getTime() < ANALYSIS_CACHE_HOURS * 3_600_000;
}
