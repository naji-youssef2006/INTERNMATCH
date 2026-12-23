/**
 * Inspecteur de dépôt GitHub (étudiant) : exploration fine et économique, puis fiche d'analyse ancrée.
 * - Passe 1 : arborescence (API Git Trees, recursive=1) filtrée sans bruit ni secrets, lecture des fichiers structurants.
 * - Passe 2 : lecture ciblée selon la question, dans un budget de caractères maîtrisé (fichiers tronqués proprement).
 * - Analyse : callJson sur la cascade LLM (stack, architecture, idées clés, compromis) ; chaque élément est revalidé
 *   contre les extraits lus (zéro invention). Sans LLM : analyse locale déterministe à partir des manifestes et de l'arbre.
 * - Mémoire : la fiche (`ProjectSession`) est renvoyée au client et rejouée à chaque tour (revalidée par zod côté serveur).
 * Lecture seule : aucun écriture en base, aucun appel qui modifie un dépôt.
 */
import { z } from "zod";
import { PROJECT_ANALYSIS_PROMPT, extractionEnabled, type ProviderId } from "@/config/ai";
import { normalizeKey } from "../import/normalize";
import { InvalidLlmOutput, callJson, type ChatTurn, type LlmDeps } from "../ai/llm";
import type { Lang } from "./lang";

/* ------------------------------ Limites ------------------------------ */

export const INSPECT_LIMITS = {
  /** Budget total de caractères d'extraits envoyés au LLM (passes 1 + 2). */
  total: 24_000,
  pass1: 11_000,
  perFile: 3_500,
  readme: 4_000,
  maxFileBytes: 200_000,
  pass1Files: 8,
  pass2Files: 6,
  extraFiles: 4,
  extraBudget: 10_000,
  treePaths: 400,
  concurrency: 5,
  timeoutMs: 12_000,
} as const;
export const PASTED_REPO = "(code collé)";

/* ------------------------------ Types ------------------------------ */

export type RepoRef = { owner: string; repo: string; branch?: string };
export const repoName = (r: RepoRef) => `${r.owner}/${r.repo}`;
export type FileExcerpt = { path: string; text: string; truncated: boolean };

const pathSchema = z.string().min(1).max(200).refine((p) => !p.startsWith("/") && !p.split("/").includes("..") && !/[\0\r\n]/.test(p), "chemin invalide");
export const projectAnalysisSchema = z.object({
  stack: z.array(z.object({ name: z.string().min(1).max(60), role: z.string().max(200) })).max(25),
  architecture: z.string().min(1).max(1500),
  keyIdeas: z.array(z.string().min(1).max(300)).max(12),
  tradeoffsAndLimits: z.array(z.string().min(1).max(300)).max(10),
  inspectedFiles: z.array(pathSchema).max(80),
});
export type ProjectAnalysis = z.infer<typeof projectAnalysisSchema>;
/** État de session rejoué par le client à chaque tour : dépôt, fiche d'analyse, arborescence filtrée. */
export const projectSessionSchema = z.object({
  repo: z.string().min(1).max(140),
  source: z.enum(["github", "pasted"]),
  branch: z.string().max(100).optional(),
  analysis: projectAnalysisSchema,
  tree: z.array(pathSchema).max(INSPECT_LIMITS.treePaths),
  treeTruncated: z.boolean().optional(),
}).refine((s) => s.source === "pasted" || /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(s.repo), { message: "dépôt invalide" });
export type ProjectSession = z.infer<typeof projectSessionSchema>;

export type InspectDeps = LlmDeps;
export type InspectOutcome = { session: ProjectSession; excerpts: FileExcerpt[]; filesRead: number; ms: number; engine: "local" | ProviderId };

export type InspectorErrorCode = "invalid_ref" | "not_found" | "private" | "unauthorized" | "forbidden" | "rate_limit" | "empty" | "network";
export class InspectorError extends Error {
  constructor(public code: InspectorErrorCode, message: string, public retryInMin?: number) { super(message); }
}
const t = (lang: Lang, fr: string, en: string) => (lang === "en" ? en : fr);

/** Message utilisateur (sans détail technique) pour une erreur d'inspection. */
export function describeInspectorError(e: unknown, lang: Lang): string {
  const code = e instanceof InspectorError ? e.code : "network";
  switch (code) {
    case "not_found": return t(lang, "Dépôt introuvable ou privé. Vérifie l'URL ; seuls les dépôts publics peuvent être inspectés (colle sinon ton code ou ton arborescence ici).", "Repository not found or private. Check the URL; only public repositories can be inspected (or paste your code or tree here).");
    case "private": return t(lang, "Ce dépôt est privé : je ne peux inspecter que des dépôts publics. Rends-le public ou colle ton code / ton arborescence ici.", "This repository is private: I can only inspect public ones. Make it public or paste your code or tree here.");
    case "unauthorized": return t(lang, "L'accès à GitHub est refusé côté serveur (jeton invalide). Colle ton code ou ton arborescence en attendant.", "GitHub access was refused on the server (invalid token). Paste your code or tree meanwhile.");
    case "rate_limit": {
      const m = e instanceof InspectorError ? e.retryInMin : undefined;
      return t(lang, `Limite de requêtes GitHub atteinte${m ? ` : réessaie dans ${m} min environ` : " : réessaie dans quelques minutes"}. Tu peux aussi coller ton code ici.`, `GitHub rate limit reached${m ? `: retry in about ${m} min` : ": retry in a few minutes"}. You can also paste your code here.`);
    }
    case "forbidden": return t(lang, "GitHub refuse l'accès à ce dépôt (403). Colle ton code ou ton arborescence ici.", "GitHub denied access to this repository (403). Paste your code or tree here.");
    case "empty": return t(lang, "Ce dépôt est vide ou ne contient aucun fichier exploitable après filtrage.", "This repository is empty or has no usable file after filtering.");
    case "invalid_ref": return t(lang, "URL de dépôt invalide. Format attendu : https://github.com/owner/repo ou owner/repo.", "Invalid repository URL. Expected: https://github.com/owner/repo or owner/repo.");
    default: return t(lang, "GitHub est injoignable pour le moment. Réessaie, ou colle ton code ici.", "GitHub is unreachable right now. Retry, or paste your code here.");
  }
}

/* ------------------------------ Références de dépôt ------------------------------ */

const OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
const URL_RE = new RegExp(`(?:https?://)?(?:www\\.)?github\\.com/(${OWNER})/([A-Za-z0-9._-]{1,100})(?:/tree/([A-Za-z0-9._-]{1,100}))?`, "i");
const SHORT_RE = new RegExp(`(?<![\\w/.@:-])(${OWNER})/([A-Za-z0-9._-]{2,100})(?![\\w/-])`);
const RESERVED_OWNERS = new Set(["orgs", "settings", "topics", "marketplace", "features", "about", "pricing", "sponsors", "login", "join", "explore", "users", "apps", "enterprise"]);
const COMMON_SEGMENTS = new Set(["src", "lib", "app", "api", "and", "or", "client", "server", "docs", "test", "tests", "pages", "components", "public", "node_modules", "tcp", "ip", "input", "output", "http", "https", "www", "bin", "dist", "build", "utils", "styles", "assets", "config", "ci", "cd", "ui", "ux", "ml", "ai", "ia", "dev", "ops", "devops", "sre", "iac", "qa", "tcp", "udp", "etl", "elt", "cloud", "data", "web", "mobile", "cyber", "security", "network", "network", "reseau", "full", "stack", "front", "back", "frontend", "backend", "java", "python", "html", "css", "linux", "windows", "ios", "android", "sql", "nosql", "iot", "big", "machine", "learning", "deep", "systeme", "systemes", "infra", "infrastructure", "pentest", "soc", "siem"]);
const FILE_EXT_RE = /\.(ts|tsx|js|jsx|py|java|go|rs|json|ya?ml|md|sql|css|html|toml|txt|lock|png|jpe?g|svg|env|sh|xml|vue|php|rb|cs|kt)$/i;
const SHORT_INTENT = /(repo|repository|depot|github|projet|project|analys|inspect|entretien|interview|explique|explain|code)/;

function cleanRepo(raw: string): string { return raw.replace(/\.git$/i, "").replace(/[.]+$/, ""); }

/** URL GitHub, format court owner/repo (avec un mot d'intention), sinon null. */
export function parseRepoRef(text: string): RepoRef | null {
  const u = URL_RE.exec(text);
  if (u) {
    const owner = u[1];
    const repo = cleanRepo(u[2]);
    if (RESERVED_OWNERS.has(owner.toLowerCase()) || !repo) return null;
    return { owner, repo, ...(u[3] ? { branch: u[3] } : {}) };
  }
  const s = SHORT_RE.exec(text);
  if (!s) return null;
  const [, owner, rawRepo] = s;
  const repo = cleanRepo(rawRepo);
  const only = text.trim() === s[0];
  if (!repo || FILE_EXT_RE.test(repo) || RESERVED_OWNERS.has(owner.toLowerCase())) return null;
  if (COMMON_SEGMENTS.has(owner.toLowerCase()) && COMMON_SEGMENTS.has(repo.toLowerCase())) return null;
  if (!only && !SHORT_INTENT.test(normalizeKey(text))) return null;
  return { owner, repo };
}

/** Premier lien de dépôt GitHub (owner/repo) trouvé dans une liste d'URL du profil étudiant. */
export function repoFromUrls(urls: (string | null | undefined)[]): RepoRef | null {
  for (const u of urls) {
    if (!u) continue;
    const r = URL_RE.exec(u) ? parseRepoRef(u) : null;
    if (r) return r;
  }
  return null;
}

/* ------------------------------ Contenu collé ------------------------------ */

export type Pasted = { kind: "tree" | "code"; text: string };
const TREE_GLYPH = /[├└]──/;

/** Code ou arborescence collés dans le message (bloc ```, glyphes d'arbre, ou longue suite de lignes de code). */
export function detectPasted(message: string): Pasted | null {
  const fence = /```[\w+-]*\n([\s\S]*?)```/.exec(message);
  const body = fence ? fence[1] : message;
  const lines = body.split("\n").filter((l) => l.trim());
  if ((body.match(/[├└]──/g) ?? []).length >= 2) return { kind: "tree", text: body };
  if (fence && lines.length >= 3) return { kind: "code", text: body };
  if (lines.length >= 8) {
    const codeLike = lines.filter((l) => /[;{}()=<>]|^\s{2,}\S|^\s*(import|from|def|class|function|const|let|var|public|package)\b/.test(l)).length;
    if (codeLike / lines.length >= 0.5) return { kind: "code", text: body };
  }
  return null;
}

/** Reconstruit les chemins de fichiers d'une arborescence collée (├──, └──, puces ou indentation). */
export function parseTreePaste(text: string): string[] {
  const nodes: { depth: number; name: string; dir: boolean }[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim() || /^```/.test(raw.trim())) continue;
    const m = /^([ \t\u00a0│|]*)(?:([├└]──|[-+*])\s*)?(\S.*?)\s*$/.exec(raw.replace(/\t/g, "    "));
    if (!m) continue;
    const name = m[3].replace(/\s+(#|\/\/|←|<-|--).*$/, "").replace(/\s{2,}.*$/, "").trim();
    if (!name || name === "." || name === "│") continue;
    const width = m[1].length + (m[2] ? 4 : 0);
    nodes.push({ depth: Math.floor(width / 4), name: name.replace(/^\.\//, ""), dir: name.endsWith("/") });
  }
  if (!nodes.length) return [];
  const minDepth = Math.min(...nodes.map((n) => n.depth));
  const norm = nodes.map((n) => ({ ...n, depth: n.depth - minDepth }));
  const roots = norm.filter((n) => n.depth === 0);
  const dropRoot = roots.length === 1 && roots[0].dir && norm.length > 1;
  const stack: string[] = [];
  const files: string[] = [];
  norm.forEach((n, i) => {
    const d = dropRoot ? n.depth - 1 : n.depth;
    if (d < 0) return;
    stack.length = d;
    stack[d] = n.name.replace(/\/$/, "");
    const isDir = n.dir || (norm[i + 1] ? norm[i + 1].depth > n.depth : false);
    if (!isDir) files.push(stack.slice(0, d + 1).join("/"));
  });
  return files.filter((p) => !isNoisePath(p));
}

/* ------------------------------ Filtrage du bruit et des secrets ------------------------------ */

const NOISE_DIRS = new Set(["node_modules", ".next", ".git", "dist", "build", "coverage", "__pycache__", ".venv", "venv", ".idea", ".vscode", ".turbo", ".cache", "target", ".gradle", "vendor", ".pytest_cache", ".mypy_cache", ".nuxt", ".svelte-kit", ".parcel-cache"]);
const LOCK_FILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "poetry.lock", "cargo.lock", "composer.lock", "gemfile.lock", "bun.lockb", "go.sum", "pipfile.lock", "npm-shrinkwrap.json"]);
const BINARY_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "avif", "tiff", "psd", "pdf", "zip", "tar", "gz", "tgz", "rar", "7z", "woff", "woff2", "ttf", "otf", "eot", "mp3", "mp4", "mov", "avi", "webm", "wav", "exe", "dll", "so", "dylib", "class", "jar", "pyc", "bin", "dat", "sqlite", "sqlite3", "db", "onnx", "pt", "h5", "pkl", "parquet", "csv", "xlsx", "docx", "pptx"]);
const SECRET_EXT = new Set(["pem", "key", "p12", "pfx", "crt", "cer", "jks", "keystore"]);

/** Vrai pour un dossier / fichier inutile (dépendances, build, verrous, binaires) ou sensible (.env*, clés). */
export function isNoisePath(path: string): boolean {
  const segs = path.split("/");
  const base = (segs.at(-1) ?? "").toLowerCase();
  if (segs.slice(0, -1).some((d) => NOISE_DIRS.has(d.toLowerCase()))) return true;
  if (base.startsWith(".env")) return true;
  if (LOCK_FILES.has(base) || base.endsWith(".lock") || base.endsWith(".min.js") || base.endsWith(".min.css") || base.endsWith(".map")) return true;
  const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : "";
  if (BINARY_EXT.has(ext) || SECRET_EXT.has(ext)) return true;
  if (/^(id_rsa|id_ed25519|credentials|secrets?)(\.|$)/.test(base)) return true;
  return false;
}

export type TreeEntry = { path: string; type: string; size?: number };
/** Fichiers utiles uniquement (blobs, hors bruit, hors secrets) avec leur taille. */
export function filterTree(entries: TreeEntry[]): { path: string; size?: number }[] {
  return entries.filter((e) => e.type === "blob" && typeof e.path === "string" && e.path && !isNoisePath(e.path)).map((e) => ({ path: e.path, size: e.size }));
}

const SECRET_ASSIGN = /((?:api[_-]?key|secret|token|passw(?:or)?d|private[_-]?key|authorization|bearer|client[_-]?secret)[\w-]*["']?\s*[:=]\s*)(["'`])[^"'`\n]{8,}\2/gi;
const SECRET_TOKEN = /\b(?:ghp_|gho_|ghs_|github_pat_|sk-|AIza|gsk_|xox[bp]-)[A-Za-z0-9_-]{16,}/g;
/** Masque les valeurs qui ressemblent à des secrets avant tout envoi au LLM. */
export function redactSecrets(text: string): string {
  return text.replace(SECRET_ASSIGN, "$1$2[REDACTED]$2").replace(SECRET_TOKEN, "[REDACTED]");
}

/** Tronque au dernier saut de ligne ; le total (marqueur compris) ne dépasse jamais `max`. */
export function truncateText(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  const marker = (omitted: number) => `\n… [tronqué : ${omitted} caractères omis]`;
  const room = Math.max(0, max - marker(text.length).length);
  const cut = text.slice(0, room);
  const nl = cut.lastIndexOf("\n");
  const head = nl > room * 0.6 ? cut.slice(0, nl) : cut;
  return { text: head + marker(text.length - head.length), truncated: true };
}

/* ------------------------------ Sélection des fichiers ------------------------------ */

const MANIFESTS = new Set(["package.json", "requirements.txt", "pyproject.toml", "cargo.toml", "pom.xml", "go.mod", "build.gradle", "build.gradle.kts", "composer.json", "gemfile", "pipfile", "setup.py"]);
const ENTRY_RE = /(^|\/)(main\.(py|go|rs|ts|js|java)|app\.py|manage\.py|server\.(ts|js)|index\.(ts|js|tsx|jsx)|application\.java|layout\.tsx|page\.tsx|proxy\.ts|middleware\.ts|__main__\.py)$/;
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|py|java|go|rs|rb|php|cs|kt|sql|prisma|vue|svelte|ya?ml|toml)$/i;
const CORE_DIR = /^(src\/(app|lib|api|server|core|services?)|app|lib|api|server|backend|core|services?|cmd|internal|pkg)\//;

/** Priorité d'un fichier structurant pour la passe 1 (0 : non prioritaire). */
export function priorityOf(path: string): number {
  const lower = path.toLowerCase();
  const segs = lower.split("/");
  const base = segs.at(-1) ?? "";
  const depth = segs.length - 1;
  if (depth === 0 && /^readme(\.(md|rst|txt))?$/.test(base)) return 100;
  if (MANIFESTS.has(base)) return depth === 0 ? 90 : Math.max(40, 70 - depth * 10);
  if (/^dockerfile(\..+)?$/.test(base) || /^docker-compose(\.[\w-]+)?\.ya?ml$/.test(base) || /^compose\.ya?ml$/.test(base)) return depth <= 1 ? 80 : 45;
  if (base === "schema.sql" || base === "schema.prisma") return depth <= 2 ? 70 : 45;
  if (/(^|\/)(migrations?|db\/migrate)\//.test(lower) && base.endsWith(".sql")) return 35 - Math.min(depth, 5);
  if (ENTRY_RE.test(lower) && depth <= 3) return 55 - depth * 5;
  if (/^\.github\/workflows\/.+\.ya?ml$/.test(lower)) return 30;
  if (CORE_DIR.test(lower) && CODE_EXT.test(base)) return 20 - Math.min(depth, 8);
  return 0;
}
const groupOf = (path: string): string => {
  const lower = path.toLowerCase();
  if (/(^|\/)(migrations?|db\/migrate)\//.test(lower)) return "migration";
  if (lower.startsWith(".github/workflows/")) return "workflow";
  if (MANIFESTS.has(lower.split("/").at(-1) ?? "")) return "manifest";
  return "other";
};
const GROUP_MAX: Record<string, number> = { migration: 2, workflow: 1, manifest: 3 };

/** Passe 1 : cartographie sans bruit, fichiers structurants triés par priorité. */
export function selectStructural(paths: string[], limit: number = INSPECT_LIMITS.pass1Files): string[] {
  const ranked = paths.map((p) => ({ p, s: priorityOf(p) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.p.length - b.p.length || a.p.localeCompare(b.p));
  const counts: Record<string, number> = {};
  const out: string[] = [];
  for (const { p } of ranked) {
    const g = groupOf(p);
    if ((counts[g] ?? 0) >= (GROUP_MAX[g] ?? Infinity)) continue;
    counts[g] = (counts[g] ?? 0) + 1;
    out.push(p);
    if (out.length >= limit) break;
  }
  return out;
}

type Topic = { id: string; ask: RegExp; path: RegExp };
const TOPICS: Topic[] = [
  { id: "auth", ask: /\b(auth\w*|login|connexion|session|jwt|oauth|mot de passe|password|roles?|permissions?|token)\b/, path: /auth|login|session|jwt|oauth|middleware|proxy|guard|permission|rbac|password/ },
  { id: "db", ask: /\b(base de donnees|database|db|sql|supabase|postgres\w*|prisma|schema|migrations?|orm|rls|mongo\w*|tables?|donnees)\b/, path: /schema|migration|prisma|\.sql$|models?\/|(^|\/)db\/|database|supabase|repositor|entities/ },
  { id: "ai", ask: /\b(ia|ai|llm|rag|agents?|cascade|gemini|groq|openai|mistral|openrouter|prompts?|embeddings?|modeles?|chatbot|nlp|tokens?|quotas?|hallucination\w*|fournisseurs?|providers?)\b/, path: /llm|(^|[/_-])ai([/_.-]|$)|agent|rag|prompt|embedding|chat|openai|gemini|groq|langchain|mistral|quota|cooldown|provider/ },
  { id: "api", ask: /\b(api|endpoints?|routes?|rest|graphql|serveur|server|backend|controllers?)\b/, path: /api|route|controller|server|handler|graphql|resolver|service/ },
  { id: "ui", ask: /\b(ui|interface|front|frontend|composants?|components?|pages?|react|css|design|ux|tailwind)\b/, path: /component|page\.|views?\/|(^|\/)ui\/|\.tsx$|\.vue$|\.svelte$|\.css$/ },
  { id: "tests", ask: /\b(tests?|jest|vitest|pytest|couverture|coverage|qualite)\b/, path: /test|spec|__tests__|e2e|cypress|playwright/ },
  { id: "infra", ask: /\b(docker\w*|deploy\w*|deploiement|ci|cd|kubernetes|k8s|terraform|pipeline|infra\w*|hebergement|production)\b/, path: /docker|k8s|helm|terraform|\.github\/workflows|\.gitlab-ci|deploy|infra|compose|vercel|nginx/ },
  { id: "security", ask: /\b(securite|security|validation|injection|xss|secrets?|chiffr\w*|rls)\b/, path: /security|valid|schema|sanit|crypto|auth|policy|middleware|rls/ },
];
const STOP_TOKENS = new Set(["dans", "pour", "avec", "mais", "comment", "pourquoi", "quel", "quels", "quelle", "quelles", "mon", "mes", "projet", "depot", "repo", "github", "code", "fichier", "fichiers", "explique", "expliquer", "analyse", "analyser", "entretien", "technique", "simule", "simuler", "expliquer", "fonctionne", "fonctionnement", "peux", "tu", "fait", "faire", "cette", "cela", "this", "that", "with", "from", "what", "have", "does", "about", "project", "repository", "interview", "explain", "your"]);

const cleanQuestion = (q: string) => normalizeKey(q).replace(/(?:https?:\/\/)?(?:www\.)?github\.com\/\S+/g, " ").replace(/\S+\/\S+/g, " ");
export const topicsOf = (question: string): Topic[] => { const n = cleanQuestion(question); return TOPICS.filter((x) => x.ask.test(n)); };
export const tokensOf = (question: string): string[] => [...new Set((cleanQuestion(question).match(/[a-z0-9_]{4,}/g) ?? []).filter((w) => !STOP_TOKENS.has(w)))];

/** Passe 2 : fichiers les plus pertinents pour la question (hors fichiers déjà lus). `matched` : la question vise un module précis. */
export function selectForQuestion(paths: string[], question: string, o: { exclude?: Set<string>; limit: number; requireMatch?: boolean }): { picks: string[]; matched: boolean } {
  const topics = topicsOf(question);
  const tokens = tokensOf(question);
  const targeted = topics.length > 0 || tokens.length > 0;
  const testsAsked = topics.some((x) => x.id === "tests");
  const scored = paths.filter((p) => !o.exclude?.has(p)).map((p) => {
    const lower = p.toLowerCase();
    const depth = lower.split("/").length - 1;
    let s = 0;
    let hit = false;
    for (const tp of topics) if (tp.path.test(lower)) { s += 4; hit = true; }
    let tk = 0;
    for (const w of tokens) if (lower.includes(w) && tk < 2) { s += 5; tk++; hit = true; }
    if (CODE_EXT.test(lower)) s += 1;
    if (CORE_DIR.test(lower)) s += 2;
    if (/(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\./.test(lower) && !testsAsked) s -= 3;
    if (/\.md$/.test(lower)) s -= 2;
    s -= depth * 0.2;
    return { p, s, hit };
  });
  const matched = scored.some((x) => x.hit && x.s >= 4);
  if (o.requireMatch && !matched) return { picks: [], matched };
  const min = targeted && matched ? 4 : 2;
  const picks = scored.filter((x) => x.s >= min && (!(targeted && matched) || x.hit)).sort((a, b) => b.s - a.s || a.p.localeCompare(b.p)).slice(0, o.limit).map((x) => x.p);
  return { picks, matched };
}

/* ------------------------------ Accès GitHub ------------------------------ */

type Fetcher = typeof fetch;
const fetcher = (d: InspectDeps): Fetcher => d.fetch ?? fetch;
const envOf = (d: InspectDeps) => d.env ?? process.env;

async function failFrom(res: Response): Promise<never> {
  let message = "";
  try { message = String(((await res.clone().json()) as { message?: string })?.message ?? ""); } catch { /* corps non JSON */ }
  const remaining = res.headers.get("x-ratelimit-remaining");
  if (res.status === 404) throw new InspectorError("not_found", "404");
  if (res.status === 401) throw new InspectorError("unauthorized", "401");
  if (res.status === 409) throw new InspectorError("empty", "409");
  if (res.status === 429 || (res.status === 403 && (remaining === "0" || /rate limit|abuse|secondary/i.test(message)))) {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const retry = Number(res.headers.get("retry-after"));
    const min = Number.isFinite(retry) && retry > 0 ? Math.ceil(retry / 60) : Number.isFinite(reset) && reset > 0 ? Math.max(1, Math.ceil((reset * 1000 - Date.now()) / 60_000)) : undefined;
    throw new InspectorError("rate_limit", "rate limit", min);
  }
  if (res.status === 403) throw new InspectorError("forbidden", "403");
  throw new InspectorError("network", `HTTP ${res.status}`);
}

async function ghGet(url: string, deps: InspectDeps, o: { auth: boolean }): Promise<Response> {
  const token = envOf(deps).GITHUB_TOKEN?.trim();
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "PFE-MATCH", "X-GitHub-Api-Version": "2022-11-28" };
  if (o.auth && token) headers.Authorization = `Bearer ${token}`;
  try {
    return await fetcher(deps)(url, { headers, signal: AbortSignal.timeout(deps.timeoutMs ?? INSPECT_LIMITS.timeoutMs) });
  } catch {
    throw new InspectorError("network", "network");
  }
}

/** Dépôt public uniquement : un GITHUB_TOKEN serveur ne doit jamais ouvrir un dépôt privé à un autre utilisateur. */
async function fetchRepoMeta(ref: RepoRef, deps: InspectDeps): Promise<{ branch: string }> {
  const res = await ghGet(`https://api.github.com/repos/${ref.owner}/${ref.repo}`, deps, { auth: true });
  if (!res.ok) await failFrom(res);
  const j = (await res.json().catch(() => null)) as { private?: boolean; default_branch?: string } | null;
  if (j?.private === true) throw new InspectorError("private", "private");
  return { branch: ref.branch ?? j?.default_branch ?? "HEAD" };
}

async function fetchTree(ref: RepoRef, branch: string, deps: InspectDeps): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
  const res = await ghGet(`https://api.github.com/repos/${ref.owner}/${ref.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, deps, { auth: true });
  if (!res.ok) await failFrom(res);
  const j = (await res.json().catch(() => null)) as { tree?: TreeEntry[]; truncated?: boolean } | null;
  if (!j || !Array.isArray(j.tree)) throw new InspectorError("network", "arbre illisible");
  return { entries: j.tree, truncated: Boolean(j.truncated) };
}

async function fetchRaw(ref: RepoRef, branch: string, path: string, deps: InspectDeps): Promise<string | null> {
  if (path.split("/").includes("..")) return null;
  const url = `https://raw.githubusercontent.com/${ref.owner}/${ref.repo}/${encodeURIComponent(branch)}/${path.split("/").map(encodeURIComponent).join("/")}`;
  try {
    const res = await fetcher(deps)(url, { headers: { "User-Agent": "PFE-MATCH" }, signal: AbortSignal.timeout(deps.timeoutMs ?? INSPECT_LIMITS.timeoutMs) });
    if (!res.ok) return null;
    const text = await res.text();
    return text.includes("\u0000") ? null : text;
  } catch { return null; }
}

/* ------------------------------ Résolution d'un dépôt par son nom ------------------------------ */

const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Distance d'édition (Levenshtein) : tolère une faute de frappe (« ressurect » → « resurrect »). */
function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}
/** Le nom cité (« ressurect », « owner/repo ») désigne-t-il ce dépôt ? Correspondance partielle insensible à la casse. */
export function nameMatchesRepo(name: string, repo: string): boolean {
  const n = flat(name.split("/").at(-1) ?? name);
  const r = flat(repo.split("/").at(-1) ?? repo);
  return n.length >= 3 && r.length >= 3 && (r.includes(n) || n.includes(r));
}
/** Nom d'utilisateur GitHub cité dans le message (« github.com/user » sans dépôt), sinon null. */
export function usernameFromText(text: string): string | null {
  const m = new RegExp(`github\\.com/(${OWNER})(?![\\w-]*/[\\w.-])(?=[\\s?.,;)!]|$)`, "i").exec(text);
  return m && !RESERVED_OWNERS.has(m[1].toLowerCase()) ? m[1] : null;
}

/** Dépôts publics d'un utilisateur : GET /users/{username}/repos?per_page=100 (noms seulement). */
export async function listUserRepos(username: string, deps: InspectDeps): Promise<string[]> {
  const res = await ghGet(`https://api.github.com/users/${encodeURIComponent(username)}/repos?per_page=100&sort=updated`, deps, { auth: true });
  if (!res.ok) await failFrom(res);
  const j = (await res.json().catch(() => null)) as { name?: string; private?: boolean }[] | null;
  if (!Array.isArray(j)) throw new InspectorError("network", "liste illisible");
  return j.filter((r) => typeof r.name === "string" && r.private !== true).map((r) => r.name as string);
}

export type RepoResolution =
  | { ok: true; ref: RepoRef; via: "profile" | "github" }
  | { ok: false; reason: "none" | "ambiguous" | "no_username" | "error"; candidates: string[]; username: string | null; error?: unknown };

/**
 * Résout un nom de projet en dépôt : d'abord les liens des projets du profil (student_projects.source_url), sinon la liste
 * publique `GET /users/{username}/repos?per_page=100` (correspondance partielle insensible à la casse, puis faute de frappe).
 * Un seul candidat : résolu. Plusieurs ou aucun : échec avec la liste à proposer à l'étudiant.
 */
export async function resolveRepoByName(name: string, src: { profileUrls: string[]; username: string | null }, deps: InspectDeps = {}): Promise<RepoResolution> {
  const target = flat(name.split("/").at(-1) ?? name);
  const pick = <T>(items: T[], nameOf: (x: T) => string): { hit: T | null; many: T[] } => {
    const partial = items.filter((x) => nameMatchesRepo(name, nameOf(x)));
    const exact = partial.filter((x) => flat(nameOf(x)) === target);
    if (exact.length === 1) return { hit: exact[0], many: [] };
    if (partial.length === 1) return { hit: partial[0], many: [] };
    if (partial.length > 1) return { hit: null, many: partial };
    if (target.length >= 5) {
      const near = items.filter((x) => editDistance(target, flat(nameOf(x))) <= (target.length >= 8 ? 2 : 1));
      if (near.length === 1) return { hit: near[0], many: [] };
      if (near.length > 1) return { hit: null, many: near };
    }
    return { hit: null, many: [] };
  };
  const fromProfile = src.profileUrls.map((u) => (URL_RE.test(u) ? parseRepoRef(u) : null)).filter((r): r is RepoRef => Boolean(r));
  const p = pick(fromProfile, (r) => r.repo);
  if (p.hit) return { ok: true, ref: p.hit, via: "profile" };
  if (p.many.length) return { ok: false, reason: "ambiguous", candidates: p.many.map(repoName), username: src.username };
  if (!src.username) return { ok: false, reason: "no_username", candidates: fromProfile.map(repoName), username: null };
  let repos: string[];
  try { repos = await listUserRepos(src.username, deps); } catch (error) { return { ok: false, reason: "error", candidates: [], username: src.username, error }; }
  const g = pick(repos, (r) => r);
  if (g.hit) return { ok: true, ref: { owner: src.username, repo: g.hit }, via: "github" };
  if (g.many.length) return { ok: false, reason: "ambiguous", candidates: g.many.map((r) => `${src.username}/${r}`), username: src.username };
  return { ok: false, reason: "none", candidates: repos.slice(0, 20).map((r) => `${src.username}/${r}`), username: src.username };
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

/** Lit les fichiers (en parallèle borné) puis les range dans l'ordre, masqués et tronqués, sans dépasser `budget`. */
async function readFiles(ref: RepoRef, branch: string, picks: { path: string; size?: number }[], o: { perFile: number; budget: number }, deps: InspectDeps): Promise<FileExcerpt[]> {
  const usable = picks.filter((p) => (p.size ?? 0) <= INSPECT_LIMITS.maxFileBytes);
  const raw = await pool(usable, INSPECT_LIMITS.concurrency, (p) => fetchRaw(ref, branch, p.path, deps));
  const out: FileExcerpt[] = [];
  let left = o.budget;
  usable.forEach((p, i) => {
    const body = raw[i];
    if (body == null || left < 300) return;
    const cap = Math.min(/^readme/i.test(p.path.split("/").at(-1) ?? "") && !p.path.includes("/") ? INSPECT_LIMITS.readme : o.perFile, left);
    const cut = truncateText(redactSecrets(body), cap);
    out.push({ path: p.path, text: cut.text, truncated: cut.truncated });
    left -= cut.text.length;
  });
  return out;
}

/* ------------------------------ Analyse ------------------------------ */

const llmAnalysisSchema = projectAnalysisSchema.omit({ inspectedFiles: true });
const PATH_LIKE = /(\/|\.(?:tsx?|jsx?|mjs|py|java|go|rs|rb|php|cs|kt|sql|prisma|vue|svelte|json|ya?ml|toml|md|css|html)$)/i;

/**
 * Chemins cités dans un texte : parenthèse finale « (src/x.ts) » et `backticks`. En mode `loose` (réponses libres),
 * un nom nu comme `res.json` ou `Next.js` n'est pas pris pour un fichier : seuls les chemins avec « / » comptent.
 */
export function citedPaths(item: string, o: { loose?: boolean } = {}): string[] {
  const out: string[] = [];
  for (const m of item.matchAll(/`([^`]+)`/g)) if (!o.loose || m[1].includes("/")) out.push(m[1]);
  const tail = /\(([^()]+)\)\s*[.!]?\s*$/.exec(item);
  if (tail) out.push(...tail[1].split(/[,;]/));
  return out.map((s) => s.trim().replace(/^\.\//, "").replace(/:\d+(-\d+)?$/, ""))
    .filter((s) => s && PATH_LIKE.test(s) && !/\s/.test(s) && !/^[A-Z][A-Za-z0-9]*\.(js|ts)$/.test(s));
}
export const isKnownPath = (p: string, known: Set<string>): boolean => known.has(p) || [...known].some((k) => k.endsWith(`/${p}`) || (p.endsWith("/") && k.startsWith(p)));

/**
 * Revalide une fiche produite par le LLM : schéma, technologies présentes dans les extraits ou l'arbre,
 * éléments citant un fichier inconnu retirés. Lève InvalidLlmOutput (=> fournisseur suivant) si rien n'est exploitable.
 */
export function groundAnalysis(raw: unknown, ctx: { known: Set<string>; corpus: string }): Omit<ProjectAnalysis, "inspectedFiles"> {
  const parsed = llmAnalysisSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidLlmOutput("fiche invalide");
  const a = parsed.data;
  const low = ctx.corpus.toLowerCase();
  const alnum = low.replace(/[^a-z0-9]/g, "");
  const word = (v: string) => new RegExp(`(?<![a-z0-9])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`).test(low);
  const present = (name: string) => {
    const n = name.toLowerCase().trim();
    const first = n.split(/[\s./-]+/)[0];
    const flat = n.replace(/[^a-z0-9]/g, "");
    return (n.length >= 2 && word(n)) || (first.length >= 3 && word(first)) || (flat.length >= 5 && alnum.includes(flat));
  };
  const stack = a.stack.filter((s) => present(s.name));
  if (a.stack.length && !stack.length) throw new InvalidLlmOutput("technologies non retrouvées");
  const keep = (items: string[]) => items.filter((it) => citedPaths(it).every((p) => isKnownPath(p, ctx.known)));
  const keyIdeas = keep(a.keyIdeas);
  if (a.keyIdeas.length && !keyIdeas.length) throw new InvalidLlmOutput("fichiers cités inconnus");
  return { stack, architecture: a.architecture, keyIdeas, tradeoffsAndLimits: keep(a.tradeoffsAndLimits) };
}

/** Préfixe de l'idée « sujets observés » (analyse locale) : sert à détecter des concepts, jamais affichée telle quelle. */
export const OBSERVED_FR = "Sujets observés dans le code lu";
export const OBSERVED_EN = "Topics observed in the code read";
const GENERIC_DIRS = new Set(["src", "lib", "app", "tests", "test", "public", "docs"]);
const GENERIC_FILES = new Set(["index.ts", "index.js", "index.tsx", "page.tsx", "layout.tsx", "package.json", "readme.md", "main.py", "app.py", "tsconfig.json", "dockerfile", "requirements.txt"]);
function packageNames(path: string, text: string): string[] {
  const base = path.split("/").at(-1)?.toLowerCase() ?? "";
  const names: string[] = [];
  if (base === "package.json") {
    for (const m of text.matchAll(/"(@?[\w./-]+)"\s*:\s*"[\^~><=*]?\d[^"]*"/g)) if (!["version", "node", "npm"].includes(m[1])) names.push(m[1]);
  } else if (base === "requirements.txt") {
    for (const l of text.split("\n")) { const m = /^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*(?:[=<>~!]|$)/.exec(l.trim()); if (m) names.push(m[1]); }
  } else if (base === "go.mod") {
    for (const m of text.matchAll(/^\s*([\w./-]+\.[\w./-]+)\s+v\d/gm)) names.push(m[1]);
  } else if (base === "pom.xml") {
    for (const m of text.matchAll(/<artifactId>([^<]+)<\/artifactId>/g)) names.push(m[1]);
  } else if (base === "cargo.toml") {
    const sec = /\[dependencies\]([\s\S]*?)(?=\n\[|$)/.exec(text)?.[1] ?? "";
    for (const m of sec.matchAll(/^([A-Za-z0-9_-]+)\s*=/gm)) names.push(m[1]);
  } else if (base === "pyproject.toml") {
    const sec = /dependencies\s*=\s*\[([\s\S]*?)\]/.exec(text)?.[1] ?? "";
    for (const m of sec.matchAll(/"([A-Za-z0-9_.-]+)/g)) names.push(m[1]);
  }
  return names;
}

/** Analyse déterministe (sans LLM) : uniquement des faits observables (manifestes, arbre, présence de fichiers). */
export function localAnalysis(paths: string[], excerpts: FileExcerpt[], lang: Lang): Omit<ProjectAnalysis, "inspectedFiles"> {
  const seen = new Set<string>();
  const stack: ProjectAnalysis["stack"] = [];
  for (const ex of excerpts) {
    for (const name of packageNames(ex.path, ex.text)) {
      const key = name.toLowerCase();
      if (seen.has(key) || stack.length >= 15) continue;
      seen.add(key);
      stack.push({ name, role: t(lang, `dépendance déclarée dans ${ex.path}`, `dependency declared in ${ex.path}`) });
    }
    if (ex.path.endsWith(".py") || /\.(ts|tsx|js|jsx)$/.test(ex.path)) {
      for (const m of ex.text.matchAll(/^\s*(?:import\s+(?:[\w*{}\s,]+\s+from\s+)?["']([^"'./][^"']*)["']|from\s+([A-Za-z][\w.]*)\s+import|import\s+([A-Za-z][\w.]*)\s*$)/gm)) {
        const spec = m[1] ?? m[2] ?? m[3] ?? "";
        const parts = spec.split("/");
        const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0].split(".")[0];
        const key = name.toLowerCase();
        if (name && !seen.has(key) && stack.length < 15) { seen.add(key); stack.push({ name, role: t(lang, `importé dans ${ex.path}`, `imported in ${ex.path}`) }); }
      }
    }
  }
  const tops = new Map<string, number>();
  const rootFiles: string[] = [];
  for (const p of paths) {
    const segs = p.split("/");
    if (segs.length === 1) rootFiles.push(p); else tops.set(segs[0], (tops.get(segs[0]) ?? 0) + 1);
  }
  const dirs = [...tops.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([d, n]) => `${d}/ (${n})`);
  const architecture = [
    dirs.length ? t(lang, `Dossiers principaux (nombre de fichiers) : ${dirs.join(", ")}.`, `Main folders (file count): ${dirs.join(", ")}.`) : t(lang, "Tous les fichiers sont à la racine.", "All files are at the root."),
    rootFiles.length ? t(lang, `À la racine : ${rootFiles.slice(0, 8).join(", ")}.`, `At the root: ${rootFiles.slice(0, 8).join(", ")}.`) : "",
  ].filter(Boolean).join(" ").slice(0, 1500) || t(lang, "Arborescence non déterminée.", "Structure not determined.");

  const has = (re: RegExp) => paths.find((p) => re.test(p.toLowerCase()));
  const keyIdeas: string[] = [];
  const readme = excerpts.find((e) => /^readme/i.test(e.path));
  const title = readme?.text.split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).find((l) => l.length > 3 && !l.startsWith("[") && !l.startsWith("!") && !l.startsWith("<"));
  if (readme && title) keyIdeas.push(t(lang, `Présentation du projet : ${title.slice(0, 160)} (${readme.path})`, `Project presentation: ${title.slice(0, 160)} (${readme.path})`));
  const docker = has(/(^|\/)dockerfile/);
  if (docker) keyIdeas.push(t(lang, `Conteneurisation avec Docker (${docker})`, `Containerised with Docker (${docker})`));
  const wf = has(/^\.github\/workflows\//);
  if (wf) keyIdeas.push(t(lang, `Intégration continue GitHub Actions (${wf})`, `GitHub Actions continuous integration (${wf})`));
  const schema = has(/(schema\.(sql|prisma))$/) ?? has(/(^|\/)migrations?\/.+\.sql$/);
  if (schema) keyIdeas.push(t(lang, `Modèle de données versionné (${schema})`, `Versioned data model (${schema})`));
  const tests = has(/(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\./);
  if (tests) keyIdeas.push(t(lang, `Tests automatisés présents (${tests})`, `Automated tests present (${tests})`));

  const TOPIC_WORDS = ["rag", "retrieval", "embedding", "pgvector", "gemini", "groq", "mistral", "openrouter", "openai", "anthropic", "cascade", "quota", "token", "rate limit", "cooldown", "rls", "row level", "oauth", "jwt", "kubernetes"];
  const text = excerpts.map((e) => e.text.toLowerCase()).join("\n");
  const topics = TOPIC_WORDS.filter((w) => new RegExp(`(?<![a-z0-9])${w}s?(?![a-z0-9])`).test(text));
  if (topics.length) keyIdeas.push(t(lang, `${OBSERVED_FR} : ${topics.join(", ")}`, `${OBSERVED_EN}: ${topics.join(", ")}`));
  const limits: string[] = [];
  if (!readme && !has(/^readme/)) limits.push(t(lang, "Aucun README à la racine.", "No README at the root."));
  if (!tests) limits.push(t(lang, "Aucun dossier ou fichier de tests détecté dans l'arborescence.", "No test folder or file detected in the tree."));
  if (!wf) limits.push(t(lang, "Aucune CI GitHub Actions détectée (.github/workflows absent).", "No GitHub Actions CI detected (.github/workflows missing)."));
  return { stack, architecture, keyIdeas, tradeoffsAndLimits: limits };
}

const fileList = (paths: string[], cap: number) => {
  const lines: string[] = [];
  let len = 0;
  for (const p of [...paths].sort((a, b) => priorityOf(b) - priorityOf(a) || a.localeCompare(b))) {
    if (len + p.length > cap) { lines.push(`… (+${paths.length - lines.length})`); break; }
    lines.push(p);
    len += p.length + 1;
  }
  return lines.join("\n");
};

/** Fiche d'analyse : callJson sur la cascade (revalidée), sinon analyse locale. */
export async function analyzeProject(input: { repo: string; paths: string[]; excerpts: FileExcerpt[]; lang: Lang }, deps: InspectDeps): Promise<{ analysis: Omit<ProjectAnalysis, "inspectedFiles">; engine: "local" | ProviderId }> {
  const { repo, paths, excerpts, lang } = input;
  const local = () => ({ analysis: localAnalysis(paths, excerpts, lang), engine: "local" as const });
  if (!extractionEnabled(envOf(deps))) return local();
  const known = new Set([...paths, ...excerpts.map((e) => e.path)]);
  const corpus = `${[...known].join("\n")}\n${excerpts.map((e) => e.text).join("\n")}`;
  const user = [`REPO: ${repo}`, `ARBORESCENCE FILTRÉE (${paths.length} fichiers) :`, fileList(paths, 3500), "", "FICHIERS LUS :",
    ...excerpts.map((e) => `### ${e.path}\n\`\`\`\n${e.text}\n\`\`\``)].join("\n");
  const turns: ChatTurn[] = [{ role: "user", content: user }];
  const r = await callJson(`${PROJECT_ANALYSIS_PROMPT}\nLangue des valeurs : ${lang === "en" ? "anglais" : "français"}.`, turns, { ...deps, maxTokens: 2000, temperature: 0.1, maxCurrentChars: INSPECT_LIMITS.total + 8000, timeoutMs: deps.timeoutMs && deps.timeoutMs > 30_000 ? deps.timeoutMs : 40_000, deadlineMs: deps.deadlineMs ?? 45_000, skipPaused: deps.skipPaused ?? true }, (json) => groundAnalysis(json, { known, corpus })).catch(() => null);
  return r ? { analysis: r.value, engine: r.provider } : local();
}

/* ------------------------------ Orchestration ------------------------------ */

const clock = (d: InspectDeps) => d.now ?? (() => performance.now());

/** Arbre mémorisé : limité à `treePaths` entrées, les plus structurantes d'abord. */
function keepTree(paths: string[]): { tree: string[]; truncated: boolean } {
  if (paths.length <= INSPECT_LIMITS.treePaths) return { tree: paths, truncated: false };
  const ranked = [...paths].sort((a, b) => priorityOf(b) - priorityOf(a) || a.split("/").length - b.split("/").length || a.localeCompare(b));
  return { tree: ranked.slice(0, INSPECT_LIMITS.treePaths), truncated: true };
}

/** Inspection complète d'un dépôt public : passe 1 (structure), passe 2 (question), analyse, fiche de session. */
export async function inspectRepo(ref: RepoRef, question: string, lang: Lang, deps: InspectDeps = {}): Promise<InspectOutcome> {
  const now = clock(deps);
  const t0 = now();
  const { branch } = await fetchRepoMeta(ref, deps);
  const { entries, truncated } = await fetchTree(ref, branch, deps);
  const files = filterTree(entries);
  if (!files.length) throw new InspectorError("empty", "empty");
  const sizes = new Map(files.map((f) => [f.path, f.size]));
  const paths = files.map((f) => f.path);

  const first = selectStructural(paths);
  const pass1 = await readFiles(ref, branch, first.map((p) => ({ path: p, size: sizes.get(p) })), { perFile: INSPECT_LIMITS.perFile, budget: INSPECT_LIMITS.pass1 }, deps);
  const used = pass1.reduce((s, e) => s + e.text.length, 0);
  const done = new Set(pass1.map((e) => e.path));
  const second = selectForQuestion(paths, question, { exclude: new Set([...done, ...first]), limit: INSPECT_LIMITS.pass2Files }).picks;
  const pass2 = second.length ? await readFiles(ref, branch, second.map((p) => ({ path: p, size: sizes.get(p) })), { perFile: INSPECT_LIMITS.perFile, budget: Math.max(0, INSPECT_LIMITS.total - used) }, deps) : [];
  const excerpts = [...pass1, ...pass2];

  const name = repoName(ref);
  const { analysis, engine } = await analyzeProject({ repo: name, paths, excerpts, lang }, deps);
  const { tree, truncated: cut } = keepTree(paths);
  const session: ProjectSession = {
    repo: name, source: "github", branch,
    analysis: { ...analysis, inspectedFiles: excerpts.map((e) => e.path) },
    tree, ...(truncated || cut ? { treeTruncated: true } : {}),
  };
  return { session, excerpts, filesRead: excerpts.length, ms: Math.round(now() - t0), engine };
}

/** Contenu collé (code ou arborescence) : même fiche, sans appel GitHub. */
export async function inspectPasted(p: Pasted, question: string, lang: Lang, deps: InspectDeps = {}): Promise<InspectOutcome> {
  const now = clock(deps);
  const t0 = now();
  const paths = p.kind === "tree" ? parseTreePaste(p.text) : [];
  if (p.kind === "tree" && !paths.length) throw new InspectorError("empty", "empty");
  const excerpts: FileExcerpt[] = p.kind === "code" ? [{ path: PASTED_REPO, ...truncateText(redactSecrets(p.text), INSPECT_LIMITS.total) }] : [];
  const { analysis, engine } = await analyzeProject({ repo: PASTED_REPO, paths, excerpts, lang }, deps);
  const { tree } = keepTree(paths);
  void question;
  const session: ProjectSession = { repo: PASTED_REPO, source: "pasted", analysis: { ...analysis, inspectedFiles: excerpts.length ? [PASTED_REPO] : [] }, tree };
  return { session, excerpts, filesRead: excerpts.length, ms: Math.round(now() - t0), engine };
}

/**
 * Tour suivant sur le même dépôt : si la question vise un module non encore lu, charge quelques fichiers de plus
 * (budget réduit) et les ajoute à la liste des fichiers inspectés. Sans correspondance, aucun appel réseau.
 */
export async function loadMoreFiles(session: ProjectSession, question: string, deps: InspectDeps = {}): Promise<{ session: ProjectSession; excerpts: FileExcerpt[]; ms: number }> {
  const now = clock(deps);
  const t0 = now();
  const [owner, repo] = session.repo.split("/");
  if (session.source !== "github" || !owner || !repo) return { session, excerpts: [], ms: 0 };
  const sel = selectForQuestion(session.tree, question, { exclude: new Set(session.analysis.inspectedFiles), limit: INSPECT_LIMITS.extraFiles, requireMatch: true });
  if (!sel.picks.length) return { session, excerpts: [], ms: 0 };
  const excerpts = await readFiles({ owner, repo }, session.branch ?? "HEAD", sel.picks.map((path) => ({ path })), { perFile: INSPECT_LIMITS.perFile, budget: INSPECT_LIMITS.extraBudget }, deps);
  if (!excerpts.length) return { session, excerpts: [], ms: Math.round(now() - t0) };
  const next: ProjectSession = { ...session, analysis: { ...session.analysis, inspectedFiles: [...new Set([...session.analysis.inspectedFiles, ...excerpts.map((e) => e.path)])].slice(0, 80) } };
  return { session: next, excerpts, ms: Math.round(now() - t0) };
}

/* ------------------------------ Niveau de détail (vue d'ensemble par défaut) ------------------------------ */

const DETAIL_RE = /(montre.{0,20}\b(code|fichiers?|extraits?)\b|affiche.{0,20}\b(code|fichiers?)\b|\bquels? (est |sont )?(le |les |la )?fichiers?\b|\bquelles? fonctions?\b|dans quel fichier|\bou (est|se trouve|sont|se situe)\b.{0,40}\b(code|fichier|fonction)|details? techniques?|entre(s)? dans (les )?details|en detail technique|\bextraits? de code\b|\bsnippets?\b|ligne par ligne|code source|show.{0,15}\b(code|file|snippet)\b|\bwhich (file|function)s?\b|\bwhere is\b.{0,30}\b(code|file|function)\b|technical details?|source code|line by line|go deeper)/;
/** Vrai si l'étudiant demande explicitement les fichiers, fonctions ou extraits de code (sinon : vue d'ensemble sans code). */
export const wantsCodeDetail = (message: string): boolean => DETAIL_RE.test(normalizeKey(message));

const PATH_TOKEN_RE = /(?:[\w.@-]+\/)+[\w.@-]+|\b[\w-]+\.(?:tsx?|jsx?|mjs|py|java|go|rs|rb|php|cs|kt|sql|prisma|vue|svelte|json|ya?ml|toml|md|css|html)\b/gi;
const LIB_NAME_RE = /^(next|node|nuxt|vue|react|express|nest|three|chart|d3|deno|socket|ember|backbone|alpine|p5)\.(js|ts)$/i;
/** Vrai si le texte contient un chemin ou un nom de fichier (hors noms de bibliothèques comme Next.js). */
export function hasPathToken(text: string): boolean {
  return [...text.matchAll(PATH_TOKEN_RE)].some((m) => !LIB_NAME_RE.test(m[0]) && !/^@[\w.-]+\/[\w.-]+$/.test(m[0]) && !/^\d+(\.\d+)+$/.test(m[0]) && !/^(and|or|input|output|client|server|true|false)\/(and|or|input|output|client|server|true|false)$/i.test(m[0]));
}
/** Retire les parenthèses qui citent un chemin, ex. « Authentification maison (src/lib/auth.ts) » => « Authentification maison ». */
export function stripPathParens(text: string): string {
  return text.replace(/\s*\(([^()]*)\)/g, (m, inner: string) => (hasPathToken(inner) ? "" : m)).trim();
}
/**
 * Garantit une vue d'ensemble sans fichiers ni code : retire les blocs de code, les parenthèses de chemins et toute
 * ligne qui cite encore un chemin ou un nom de fichier. Les titres et le reste du texte sont conservés.
 */
export function stripCodeAndPaths(md: string): string {
  const noCode = md.replace(/```[\s\S]*?(?:```|$)/g, "");
  // Une parenthèse de chemin est retirée (la phrase reste) ; une ligne qui cite encore un chemin est supprimée en entier.
  const lines = noCode.split("\n").map((l) => stripPathParens(l));
  return lines.filter((l) => !hasPathToken(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
/** Réécrit une question d'entretien sans chemins : « `src/lib/auth.ts` » devient « ce module ». */
export function questionWithoutPaths(q: string, lang: Lang): string {
  const mod = lang === "en" ? "this module" : "ce module";
  return stripPathParens(q).replace(/`([^`]*)`/g, (m, inner: string) => (hasPathToken(inner) ? mod : m)).replace(PATH_TOKEN_RE, (m) => (LIB_NAME_RE.test(m) ? m : mod));
}
/* ------------------------------ Routage d'un tour de conversation ------------------------------ */

export type ProjectMode = "analyze" | "explain" | "interview";
/** Intention détectée (routage sémantique) transmise à la réponse : forme voulue et niveau de détail. */
export type ProjectHint = { intent: string; focusTopic: string | null; wantsCodeDetail: boolean };
/** `name` : nom de projet cité sans URL (« ressurect »), à résoudre en dépôt avant inspection. */
export type ProjectTurn = { mode: ProjectMode; ref: RepoRef | null; pasted: Pasted | null; answering: boolean; name?: string | null; hint?: ProjectHint | null };

const INTERVIEW_RE = /(entretien|interview|questions? (pieges?|techniques?)|pose.?moi des questions|interroge.?moi|quiz me|mock)/;
const ANALYZE_RE = /\b(analy[sz]\w*|inspect\w*|examin\w*|explor\w*|audit\w*|scan\w*|regarde|review)\b.{0,50}\b(depot|repo|repository|github|projet|project|code)\b|\b(depot|repo|repository|github)\b.{0,40}\b(analys\w*|inspect\w*)/;
const PROJECT_WORD = /\b(mon|ma|mes|ce|cet|cette|le|my|this|the)\s+(projet|project|repo|repository|depot|code|github|application|app)\b|\b(repo|depot|repository|github)\b/;
const EXPLAIN_VERB = /\b(expliqu\w*|justifi\w*|defend\w*|defendre|presente\w*|pitch\w*|explain|justify|present)\b/;
const STOP_RE = /^(stop|fin|arrete|arreter|termine|terminer|end|quit|on arrete|c.est bon)\b/;
const INTERVIEW_TITLES = ["simulation d'entretien", "interview simulation"];

/** Dernier message assistant : entretien de projet en cours sur ce dépôt ? */
export function inProjectInterview(history: { role: string; content: string }[], session: ProjectSession | null): boolean {
  if (!session) return false;
  const last = normalizeKey([...history].reverse().find((m) => m.role === "assistant")?.content ?? "");
  return INTERVIEW_TITLES.some((x) => last.startsWith(x)) && last.slice(0, 160).includes(normalizeKey(session.repo));
}
/** Numéro de la dernière question posée (lu dans le titre « … · question N »), 0 si aucune. */
export function lastInterviewQuestion(history: { role: string; content: string }[]): number {
  const last = normalizeKey([...history].reverse().find((m) => m.role === "assistant")?.content ?? "");
  const m = /question (\d+)/.exec(last.slice(0, 200));
  return m ? Number(m[1]) : 0;
}

const mentionsTreePath = (lowerMsg: string, tree: string[]): boolean => {
  const names = new Set<string>();
  for (const p of tree) {
    const segs = p.toLowerCase().split("/");
    for (const s of segs.slice(0, -1)) if (s.length >= 4 && !GENERIC_DIRS.has(s)) names.add(s);
    const base = segs.at(-1)!;
    const stem = base.replace(/\.[^.]+$/, "");
    if (base.length >= 5 && !GENERIC_FILES.has(base)) { names.add(base); if (stem.length >= 5) names.add(stem); }
  }
  return [...names].some((n) => lowerMsg.includes(n));
};

/**
 * Décide si le message relève de l'inspecteur de projet (analyse, explication, entretien) ou non (null => mentor classique).
 * Le contexte déjà inspecté (`session`) évite de tout relire à chaque tour.
 */
export function detectProjectTurn(message: string, history: { role: string; content: string }[], session: ProjectSession | null): ProjectTurn | null {
  const n = normalizeKey(message);
  const ref = parseRepoRef(message);
  const sameRepo = Boolean(ref && session && repoName(ref).toLowerCase() === session.repo.toLowerCase());
  const answering = inProjectInterview(history, session);
  if (answering && STOP_RE.test(n)) return null;
  if (answering && (!ref || sameRepo)) return { mode: "interview", ref: null, pasted: null, answering: true };

  const wantsInterview = INTERVIEW_RE.test(n);
  const wantsAnalysis = ANALYZE_RE.test(n);
  const pasted = ref ? null : detectPasted(message);
  const projectWord = PROJECT_WORD.test(n);
  const onlyRef = Boolean(ref) && n.replace(/https?:\/\/\S+|\S+\/\S+/g, "").trim().length < 4;

  if (ref) {
    if (wantsInterview) return { mode: "interview", ref, pasted: null, answering: false };
    if (wantsAnalysis || onlyRef || !session || !sameRepo) return { mode: wantsAnalysis || onlyRef ? "analyze" : "explain", ref, pasted: null, answering: false };
    return { mode: "explain", ref: null, pasted: null, answering: false };
  }
  if (pasted) {
    if (wantsInterview) return { mode: "interview", ref: null, pasted, answering: false };
    if (session?.source === "pasted" && !wantsAnalysis && (EXPLAIN_VERB.test(n) || projectWord)) return { mode: "explain", ref: null, pasted, answering: false };
    // Une arborescence collée est toujours analysée ; du code collé seulement sur demande explicite (sinon : mentor code).
    if (wantsAnalysis || pasted.kind === "tree") return { mode: "analyze", ref: null, pasted, answering: false };
    return null;
  }
  if (wantsInterview && (session || /\b(github|depot|repo|repository)\b/.test(n))) return { mode: "interview", ref: null, pasted: null, answering: false };
  if (wantsAnalysis && projectWord) return { mode: "analyze", ref: null, pasted: null, answering: false };
  if (session && (projectWord || EXPLAIN_VERB.test(n) || mentionsTreePath(message.toLowerCase(), session.tree))) return { mode: "explain", ref: null, pasted: null, answering: false };
  return null;
}
