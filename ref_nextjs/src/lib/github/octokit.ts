/** Implémentation réelle de GitHubApi avec Octokit (jeton lecture seule, dépôts publics). */
import { Octokit } from "@octokit/rest";
import { GitHubHttpError, type GitHubApi } from "./analyze";

function lastPage(link: string | undefined): number | null {
  const m = link?.match(/[?&]page=(\d+)[^>]*>;\s*rel="last"/);
  return m ? Number(m[1]) : null;
}

async function wrap<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const status = (e as { status?: number }).status;
    throw new GitHubHttpError(typeof status === "number" ? status : 0, (e as Error).message);
  }
}

export function createGitHubApi(token = process.env.GITHUB_TOKEN): GitHubApi {
  const gh = new Octokit({ auth: token || undefined, userAgent: "pfe-match", request: { timeout: 15_000 } });

  return {
    getRepo: (owner, repo) =>
      wrap(async () => {
        const { data } = await gh.repos.get({ owner, repo });
        return {
          private: data.private, fork: data.fork, archived: data.archived, pushed_at: data.pushed_at ?? null,
          stargazers_count: data.stargazers_count, default_branch: data.default_branch, html_url: data.html_url,
        };
      }),
    getLanguages: (owner, repo) => wrap(async () => (await gh.repos.listLanguages({ owner, repo })).data),
    getCommitStats: (owner, repo) =>
      wrap(async () => {
        try {
          const res = await gh.repos.listCommits({ owner, repo, per_page: 1 });
          const count = lastPage(res.headers.link) ?? res.data.length;
          const lastCommitAt = res.data[0]?.commit.committer?.date ?? res.data[0]?.commit.author?.date ?? null;
          return { count, lastCommitAt };
        } catch (e) {
          if ((e as { status?: number }).status === 409) return { count: 0, lastCommitAt: null }; // dépôt vide
          throw e;
        }
      }),
    getContributorsCount: (owner, repo) =>
      wrap(async () => {
        const res = await gh.repos.listContributors({ owner, repo, per_page: 1, anon: "true" });
        return lastPage(res.headers.link) ?? (Array.isArray(res.data) ? res.data.length : 0);
      }),
    getTree: (owner, repo, ref) =>
      wrap(async () => {
        const { data } = await gh.git.getTree({ owner, repo, tree_sha: ref, recursive: "1" });
        return {
          entries: data.tree.map((t) => ({ path: t.path ?? "", type: t.type ?? "", sha: t.sha ?? "", size: t.size })),
          truncated: data.truncated,
        };
      }),
    getBlobText: (owner, repo, sha) =>
      wrap(async () => {
        const { data } = await gh.git.getBlob({ owner, repo, file_sha: sha });
        return Buffer.from(data.content, (data.encoding as BufferEncoding) || "base64").toString("utf8");
      }),
  };
}
