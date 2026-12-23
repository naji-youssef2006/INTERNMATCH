/** Analyse pure des URL de projets. */

export type SourceType = "github" | "gitlab" | "demo" | "archive" | "other";

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;

/** 'https://github.com/owner/repo(.git)(/tree/...)' -> { owner, repo } ; sinon null. */
export function parseGitHubUrl(input: string | null | undefined): { owner: string; repo: string } | null {
  if (!input) return null;
  let url: URL;
  try {
    url = new URL(input.trim().startsWith("http") ? input.trim() : `https://${input.trim()}`);
  } catch {
    return null;
  }
  if (!["github.com", "www.github.com"].includes(url.hostname.toLowerCase())) return null;
  const [owner, rawRepo] = url.pathname.split("/").filter(Boolean);
  const repo = rawRepo?.replace(/\.git$/i, "");
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo)) return null;
  return { owner, repo };
}

export function detectSourceType(input: string | null | undefined): SourceType | null {
  if (!input) return null;
  if (parseGitHubUrl(input)) return "github";
  try {
    const host = new URL(input).hostname.toLowerCase();
    if (host === "gitlab.com" || host.endsWith(".gitlab.com")) return "gitlab";
    return "demo";
  } catch {
    return "other";
  }
}

export function canonicalGitHubUrl(owner: string, repo: string): string {
  return `https://github.com/${owner}/${repo}`;
}
