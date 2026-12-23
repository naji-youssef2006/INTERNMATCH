/** Inspecteur de dépôt GitHub : arborescence filtrée, lecture ciblée budgétée, erreurs GitHub, mémoire de session, entretien. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InvalidLlmOutput, cooldownState, resetCooldowns } from "@/lib/ai/llm";
import { classifyIntent, fixGithubTypos, localIntent, routeStudentTurn, type IntentOutcome, type IntentQuery } from "@/lib/agent/intent";
import { runConversation } from "@/lib/agent/conversation";
import {
  INSPECT_LIMITS, InspectorError, detectPasted, detectProjectTurn, describeInspectorError, filterTree, groundAnalysis, inspectPasted, inspectRepo, isNoisePath,
  parseRepoRef, parseTreePaste, projectSessionSchema, stripCodeAndPaths, wantsCodeDetail, redactSecrets, repoFromUrls, selectForQuestion, selectStructural, truncateText, type ProjectSession,
} from "@/lib/agent/project-inspector";
import { projectQuestions, projectTurn, stripUnknownFileClaims, type ProjectQuery } from "@/lib/agent/mentor";
import { isTestOffer, looksLikeTestIdentifier, withRealCompany, withoutTestOffers } from "@/lib/offers/company-name";
import { marketStats, searchOffers } from "@/lib/agent/offer-search";
import type { RecommendedOffer } from "@/lib/recommendations";

const AI_OFF = { AI_EXTRACTION: "off" };
const SECRET = "sk-abcdefghijklmnopqrstuvwxyz123456";
const RAW = "https://raw.githubusercontent.com/o/r/main/";

type Entry = { path: string; type: string; size?: number };
const blob = (path: string, size = 500): Entry => ({ path, type: "blob", size });
const NOISE: Entry[] = [
  blob("node_modules/x/index.js"), blob(".next/cache/a.js"), blob(".git/config"), blob("dist/main.js"), blob("build/out.js"), blob("coverage/lcov.info"),
  blob("__pycache__/a.pyc"), blob(".venv/lib/x.py"), blob("package-lock.json"), blob("yarn.lock"), blob("pnpm-lock.yaml"),
  blob("public/logo.png"), blob("public/font.woff2"), blob("docs/img.jpg"), blob(".env"), blob(".env.local"), blob("web/.env.production"),
  { path: "src", type: "tree" },
];
const USEFUL: Entry[] = [
  blob("README.md", 10_000), blob("package.json"), blob("Dockerfile"), blob("schema.sql"), blob("src/app/page.tsx"), blob("src/proxy.ts"),
  blob("src/lib/auth.ts"), blob("src/lib/db.ts"), blob("src/lib/llm.ts"), blob("tests/auth.test.ts"),
];
const FILES: Record<string, string> = {
  "README.md": `# Demo App\n${"Une application de démonstration.\n".repeat(400)}`,
  "package.json": '{"name":"demo","version":"0.1.0","dependencies":{"next":"16.5.1","react":"19.0.0","zod":"4.0.0","@supabase/supabase-js":"2.0.0"}}',
  Dockerfile: "FROM node:20\nCMD [\"npm\",\"start\"]",
  "schema.sql": "create table students (id uuid primary key);",
  "src/app/page.tsx": "export default function Page() { return null }",
  "src/proxy.ts": "export function proxy() { /* redirige vers /login */ }",
  "src/lib/auth.ts": `const API_KEY = "${SECRET}";\nexport function signIn() {}`,
  "src/lib/db.ts": "export const db = createClient()",
  "src/lib/llm.ts": "export async function callLlm() {}",
  "tests/auth.test.ts": "it('signIn', () => {})",
};

type GhOpts = { tree?: Entry[]; files?: Record<string, string>; metaStatus?: number; isPrivate?: boolean; treeStatus?: number; headers?: Record<string, string>; throwNetwork?: boolean };
function gh(o: GhOpts = {}) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const files = o.files ?? FILES;
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    if (o.throwNetwork) throw new Error("network down");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...(status === 200 ? {} : o.headers) } });
    if (url === "https://api.github.com/repos/o/r") return o.metaStatus && o.metaStatus !== 200 ? json({ message: "x" }, o.metaStatus) : json({ private: Boolean(o.isPrivate), default_branch: "main" });
    if (url.startsWith("https://api.github.com/repos/o/r/git/trees/")) return o.treeStatus && o.treeStatus !== 200 ? json({ message: "x" }, o.treeStatus) : json({ tree: o.tree ?? [...NOISE, ...USEFUL], truncated: false });
    if (url.startsWith(RAW)) {
      const path = decodeURIComponent(url.slice(RAW.length));
      return path in files ? new Response(files[path], { status: 200 }) : new Response("not found", { status: 404 });
    }
    return new Response("?", { status: 500 });
  });
  return { fetch: fn as unknown as typeof fetch, calls, fn };
}
const rawCalls = (calls: { url: string }[]) => calls.filter((c) => c.url.startsWith(RAW)).map((c) => decodeURIComponent(c.url.slice(RAW.length)));
const REF = { owner: "o", repo: "r" };

beforeEach(() => { resetCooldowns(); });

describe("références de dépôt", () => {
  it("URL complète, format court avec intention, lien de profil", () => {
    expect(parseRepoRef("Analyse https://github.com/naji/pfe-match.git stp")).toEqual({ owner: "naji", repo: "pfe-match" });
    expect(parseRepoRef("github.com/naji/pfe-match/tree/dev")).toEqual({ owner: "naji", repo: "pfe-match", branch: "dev" });
    expect(parseRepoRef("analyse le repo naji/pfe-match")).toEqual({ owner: "naji", repo: "pfe-match" });
    expect(parseRepoRef("naji/pfe-match")).toEqual({ owner: "naji", repo: "pfe-match" });
    expect(repoFromUrls([null, "https://linkedin.com/in/x", "https://github.com/o/r/tree/main"])).toMatchObject({ owner: "o", repo: "r" });
  });
  it("ne prend pas un chemin de fichier ni un simple profil pour un dépôt", () => {
    expect(parseRepoRef("regarde src/lib dans mon projet")).toBeNull();
    expect(parseRepoRef("utilise client/server pour le projet")).toBeNull();
    expect(parseRepoRef("ouvre naji/notes.md dans le repo")).toBeNull();
    expect(parseRepoRef("mon profil https://github.com/naji")).toBeNull();
    expect(parseRepoRef("bonjour tout le monde")).toBeNull();
  });
});

describe("filtrage du bruit et des secrets", () => {
  it("écarte dépendances, build, verrous, binaires et .env*", () => {
    for (const p of NOISE.filter((e) => e.type === "blob").map((e) => e.path)) expect(isNoisePath(p), p).toBe(true);
    for (const p of USEFUL.map((e) => e.path)) expect(isNoisePath(p), p).toBe(false);
    expect(filterTree([...NOISE, ...USEFUL]).map((f) => f.path)).toEqual(USEFUL.map((e) => e.path));
  });
  it("masque les secrets avant envoi au LLM", () => {
    const out = redactSecrets(`const API_KEY = "${SECRET}"; token: 'ghp_abcdefghijklmnopqrstuvwxyz0123'`);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain("ghp_abcdefghij");
    expect(out).toContain("[REDACTED]");
  });
  it("tronque proprement sans dépasser la limite", () => {
    const text = "ligne de code\n".repeat(500);
    const r = truncateText(text, 1000);
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(1000);
    expect(r.text).toContain("tronqué");
    expect(truncateText("court", 1000)).toEqual({ text: "court", truncated: false });
  });
});

describe("sélection des fichiers", () => {
  const paths = USEFUL.map((e) => e.path);
  it("passe 1 : fichiers structurants (README, manifeste, Docker, schéma, points d'entrée)", () => {
    const s = selectStructural(paths);
    expect(s.slice(0, 4)).toEqual(["README.md", "package.json", "Dockerfile", "schema.sql"]);
    expect(s).toContain("src/proxy.ts");
    expect(s.length).toBeLessThanOrEqual(INSPECT_LIMITS.pass1Files);
  });
  it("passe 2 : dépend de la question (auth, tests, base de données)", () => {
    const auth = selectForQuestion(paths, "Comment fonctionne l'authentification ?", { limit: 4 });
    expect(auth.matched).toBe(true);
    expect(auth.picks).toContain("src/lib/auth.ts");
    expect(auth.picks).not.toContain("tests/auth.test.ts");
    expect(selectForQuestion(paths, "Comment sont organisés les tests ?", { limit: 4 }).picks).toContain("tests/auth.test.ts");
    expect(selectForQuestion(paths, "Quelle base de données et quel schéma ?", { limit: 4 }).picks).toContain("schema.sql");
  });
  it("sans correspondance, requireMatch ne charge rien", () => {
    expect(selectForQuestion(paths, "ok merci", { limit: 4, requireMatch: true }).picks).toEqual([]);
  });
});

describe("inspectRepo (fetch mocké)", () => {
  it("lit l'arborescence, filtre le bruit, lit les fichiers clés et mémorise la fiche", async () => {
    const g = gh();
    const r = await inspectRepo(REF, "Comment fonctionne l'authentification ?", "fr", { fetch: g.fetch, env: AI_OFF });
    const read = rawCalls(g.calls);
    for (const noisy of NOISE) expect(read, noisy.path).not.toContain(noisy.path);
    expect(read.some((p) => p.startsWith(".env"))).toBe(false);
    expect(g.calls[0].url).toBe("https://api.github.com/repos/o/r");
    expect(g.calls.some((c) => c.url.includes("/git/trees/main?recursive=1"))).toBe(true);
    expect(r.session.repo).toBe("o/r");
    expect(r.session.tree).toEqual(USEFUL.map((e) => e.path));
    expect(r.session.analysis.inspectedFiles).toEqual(r.excerpts.map((e) => e.path));
    expect(r.session.analysis.inspectedFiles).toEqual(expect.arrayContaining(["README.md", "package.json", "Dockerfile", "schema.sql", "src/lib/auth.ts"]));
    expect(r.filesRead).toBe(r.excerpts.length);
    expect(r.engine).toBe("local");
    expect(r.session.analysis.stack.map((s) => s.name)).toEqual(expect.arrayContaining(["next", "react", "zod", "@supabase/supabase-js"]));
    expect(projectSessionSchema.safeParse(r.session).success).toBe(true);
  });
  it("respecte le budget de caractères et masque les secrets", async () => {
    const big: Record<string, string> = { ...FILES };
    const tree = [...USEFUL];
    for (let i = 0; i < 15; i++) { big[`src/lib/auth-${i}.ts`] = "export const x = 1;\n".repeat(2000); tree.push(blob(`src/lib/auth-${i}.ts`, 40_000)); }
    big["src/lib/auth.ts"] = `const API_KEY = "${SECRET}";\n${"export const y = 2;\n".repeat(1000)}`;
    const g = gh({ tree, files: big });
    const r = await inspectRepo(REF, "authentification, base de données et api", "fr", { fetch: g.fetch, env: AI_OFF });
    const total = r.excerpts.reduce((s, e) => s + e.text.length, 0);
    expect(total).toBeLessThanOrEqual(INSPECT_LIMITS.total);
    expect(r.excerpts.every((e) => e.text.length <= INSPECT_LIMITS.readme)).toBe(true);
    expect(r.excerpts.some((e) => e.truncated)).toBe(true);
    expect(r.excerpts.map((e) => e.text).join("\n")).not.toContain(SECRET);
  });
  it("passe GITHUB_TOKEN à l'API GitHub uniquement (jamais aux fichiers bruts)", async () => {
    const g = gh();
    await inspectRepo(REF, "", "fr", { fetch: g.fetch, env: { ...AI_OFF, GITHUB_TOKEN: "ghp_testtoken" } });
    const api = g.calls.filter((c) => c.url.startsWith("https://api.github.com"));
    expect(api.length).toBeGreaterThan(0);
    expect(api.every((c) => c.headers.Authorization === "Bearer ghp_testtoken")).toBe(true);
    expect(g.calls.filter((c) => c.url.startsWith(RAW)).every((c) => !c.headers.Authorization)).toBe(true);
    const anon = gh();
    await inspectRepo(REF, "", "fr", { fetch: anon.fetch, env: AI_OFF });
    expect(anon.calls.every((c) => !c.headers.Authorization)).toBe(true);
  });
});

describe("erreurs GitHub", () => {
  const run = (o: GhOpts) => inspectRepo(REF, "", "fr", { fetch: gh(o).fetch, env: AI_OFF });
  it("404 : introuvable ou privé", async () => {
    const e = await run({ metaStatus: 404 }).catch((x) => x);
    expect(e).toBeInstanceOf(InspectorError);
    expect(e.code).toBe("not_found");
    expect(describeInspectorError(e, "fr")).toMatch(/introuvable ou privé/);
  });
  it("dépôt privé refusé même si un GITHUB_TOKEN serveur y a accès", async () => {
    const e = await inspectRepo(REF, "", "fr", { fetch: gh({ isPrivate: true }).fetch, env: { ...AI_OFF, GITHUB_TOKEN: "ghp_x" } }).catch((x) => x);
    expect(e.code).toBe("private");
    expect(describeInspectorError(e, "en")).toMatch(/private/);
  });
  it("403 + x-ratelimit-remaining: 0 : rate limit avec délai", async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 600);
    const e = await run({ metaStatus: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } }).catch((x) => x);
    expect(e.code).toBe("rate_limit");
    expect(e.retryInMin).toBeGreaterThanOrEqual(9);
    expect(e.retryInMin).toBeLessThanOrEqual(11);
    expect(describeInspectorError(e, "fr")).toMatch(/Limite de requêtes GitHub/);
  });
  it("403 sans quota épuisé : accès refusé ; 429 : rate limit ; 409 : dépôt vide ; réseau coupé", async () => {
    expect((await run({ metaStatus: 403 }).catch((x) => x)).code).toBe("forbidden");
    expect((await run({ treeStatus: 429 }).catch((x) => x)).code).toBe("rate_limit");
    expect((await run({ treeStatus: 409 }).catch((x) => x)).code).toBe("empty");
    expect((await run({ metaStatus: 401 }).catch((x) => x)).code).toBe("unauthorized");
    expect((await run({ throwNetwork: true }).catch((x) => x)).code).toBe("network");
    expect((await run({ tree: NOISE }).catch((x) => x)).code).toBe("empty");
  });
  it("projectTurn : réponse claire, session précédente conservée, trace en échec", async () => {
    const prev = { ...(await inspectRepo(REF, "", "fr", { fetch: gh().fetch, env: AI_OFF })).session, repo: "x/y" };
    const q: ProjectQuery = { mode: "analyze", message: "analyse https://github.com/o/r", history: [], lang: "fr", session: prev, ref: REF, pasted: null, answering: false };
    const out = await projectTurn(q, { fetch: gh({ metaStatus: 404 }).fetch, env: AI_OFF });
    expect(out.answer.title).toBe("Inspection impossible");
    expect(out.answer.summary).toMatch(/introuvable ou privé/);
    expect(out.session).toBe(prev);
    expect(out.traces).toEqual([expect.objectContaining({ ok: false, label: "Inspection GitHub · o/r" })]);
  });
  it("limite d'inspections par utilisateur", async () => {
    const g = gh();
    const q: ProjectQuery = { mode: "analyze", message: "x", history: [], lang: "fr", session: null, ref: REF, pasted: null, answering: false };
    const out = await projectTurn(q, { fetch: g.fetch, env: AI_OFF, allowFetch: () => false });
    expect(out.answer.title).toBe("Trop d'inspections");
    expect(g.fn).not.toHaveBeenCalled();
  });
});

describe("mémoire de session sur plusieurs tours", () => {
  it("analyse puis questions : pas de nouvel appel à l'arbre, chargement ciblé d'un autre module à la demande", async () => {
    const g = gh();
    const deps = { fetch: g.fetch, env: AI_OFF };
    const base: Omit<ProjectQuery, "mode" | "message" | "session" | "ref"> = { history: [], lang: "fr", pasted: null, answering: false };
    const t1 = await projectTurn({ ...base, mode: "analyze", message: "Analyse https://github.com/o/r", session: null, ref: REF }, deps);
    expect(t1.session?.repo).toBe("o/r");
    expect(t1.traces[0]).toMatchObject({ ok: true });
    expect(t1.traces[0].label).toMatch(/^Inspection GitHub · o\/r · \d+ fichiers lus$/);
    expect(t1.answer.body).toContain("### Analyse · o/r");
    expect(t1.answer.body).toContain("**Fichiers lus");
    const after1 = g.calls.length;

    const t2 = await projectTurn({ ...base, mode: "explain", message: "Comment sont organisés les tests de mon projet ?", session: t1.session, ref: null }, deps);
    const newCalls = g.calls.slice(after1);
    expect(newCalls.some((c) => c.url.startsWith("https://api.github.com"))).toBe(false);
    expect(rawCalls(newCalls)).toEqual(["tests/auth.test.ts"]);
    expect(t2.traces).toEqual([expect.objectContaining({ label: "Inspection GitHub · o/r · 1 fichier lu", ok: true })]);
    expect(t2.session?.analysis.inspectedFiles).toContain("tests/auth.test.ts");
    // Vue d'ensemble par défaut : logique et concepts, aucun nom de fichier.
    expect(t2.answer.body).toContain("### Vue d'ensemble");
    expect(t2.answer.body).not.toContain("tests/auth.test.ts");
    expect(t2.answer.body).not.toMatch(/\.(ts|tsx|json|sql)\b/);

    const after2 = g.calls.length;
    const t3 = await projectTurn({ ...base, mode: "explain", message: "Et les tests, pourquoi ce choix ?", session: t2.session, ref: null }, deps);
    expect(g.calls.length).toBe(after2);
    expect(t3.traces).toEqual([]);
    const t4 = await projectTurn({ ...base, mode: "analyze", message: "Analyse mon dépôt GitHub", session: t3.session, ref: null }, deps);
    expect(g.calls.length).toBe(after2);
    expect(t4.session?.repo).toBe("o/r");
  });
  it("sans dépôt ni lien de profil : demande l'URL ; avec lien de profil : l'utilise", async () => {
    const g = gh();
    const q: ProjectQuery = { mode: "analyze", message: "Analyse mon dépôt GitHub", history: [], lang: "fr", session: null, ref: null, pasted: null, answering: false };
    const none = await projectTurn(q, { fetch: g.fetch, env: AI_OFF, profileUrls: async () => ["https://example.com"] });
    expect(none.answer.title).toBe("Quel dépôt ?");
    expect(g.fn).not.toHaveBeenCalled();
    const withLink = await projectTurn(q, { fetch: g.fetch, env: AI_OFF, profileUrls: async () => ["https://example.com", "https://github.com/o/r"] });
    expect(withLink.session?.repo).toBe("o/r");
  });
  it("routage : analyse, explication, entretien, hors sujet", () => {
    const sess = { repo: "o/r", source: "github", analysis: { stack: [], architecture: "a", keyIdeas: [], tradeoffsAndLimits: [], inspectedFiles: ["README.md"] }, tree: ["src/lib/auth.ts", "src/components/Navbar.tsx"] } as ProjectSession;
    expect(detectProjectTurn("Analyse mon dépôt https://github.com/o/r", [], null)).toMatchObject({ mode: "analyze", ref: REF });
    expect(detectProjectTurn("https://github.com/o/r", [], null)).toMatchObject({ mode: "analyze" });
    expect(detectProjectTurn("Fais-moi passer un entretien technique sur https://github.com/o/r", [], null)).toMatchObject({ mode: "interview", ref: REF });
    expect(detectProjectTurn("Simule un entretien technique sur mon dépôt GitHub", [], null)).toMatchObject({ mode: "interview", ref: null });
    expect(detectProjectTurn("Analyse mon dépôt GitHub", [], null)).toMatchObject({ mode: "analyze" });
    expect(detectProjectTurn("Simule un entretien technique sur mon projet", [], null)).toBeNull();
    expect(detectProjectTurn("Explique l'architecture de mon projet", [], sess)).toMatchObject({ mode: "explain" });
    expect(detectProjectTurn("Pourquoi Navbar est séparé ?", [], sess)).toMatchObject({ mode: "explain" });
    expect(detectProjectTurn("Quelles offres PFE en data ?", [], sess)).toBeNull();
    expect(detectProjectTurn("Écris-moi du code\n```python\nprint(1)\nprint(2)\nprint(3)\n```", [], null)).toBeNull();
  });
});

describe("simulation d'entretien technique (une question à la fois)", () => {
  it("question 1 → réponse → évaluation + question suivante → stop", async () => {
    const g = gh();
    const deps = { fetch: g.fetch, env: AI_OFF };
    const first = await projectTurn({ mode: "interview", message: "Fais-moi passer un entretien technique sur https://github.com/o/r", history: [], lang: "fr", session: null, ref: REF, pasted: null, answering: false }, deps);
    expect(first.answer.title).toBe("Simulation d'entretien · o/r · question 1");
    expect(first.answer.body).not.toContain("Points forts");
    expect(first.answer.body?.match(/Question suivante :/g)).toHaveLength(1);
    expect(first.session?.repo).toBe("o/r");
    const q1 = first.answer.summary;

    const assistant1 = [first.answer.title, first.answer.summary, first.answer.body ?? ""].join("\n");
    const history = [{ role: "user" as const, content: "Fais-moi passer un entretien technique" }, { role: "assistant" as const, content: assistant1 }];
    const answer = "J'ai choisi Next.js plutôt que Vite parce que le rendu serveur réduit la latence à 120 ms ; la limite est le coût d'hébergement, et j'ai testé auth.ts avec Vitest sur 20 cas.";
    const route = detectProjectTurn(answer, history, first.session);
    expect(route).toMatchObject({ mode: "interview", answering: true });

    const second = await projectTurn({ mode: "interview", message: answer, history, lang: "fr", session: first.session, ref: null, pasted: null, answering: true }, deps);
    expect(second.answer.title).toBe("Simulation d'entretien · o/r · question 2");
    expect(second.answer.body).toContain("### Points forts");
    expect(second.answer.body).toMatch(/✓/);
    expect(second.answer.body).toContain("### Ce qui manque");
    expect(second.answer.body).toContain("### Reformulation niveau ingénieur");
    expect(second.answer.body?.match(/Question suivante :/g)).toHaveLength(1);
    expect(second.answer.summary).not.toBe(q1);
    expect(g.calls.filter((c) => c.url === "https://api.github.com/repos/o/r")).toHaveLength(1);

    expect(detectProjectTurn("stop", [...history, { role: "assistant", content: [second.answer.title, second.answer.summary].join("\n") }], first.session)).toBeNull();
  });
  it("réponse pauvre : l'évaluation signale ce qui manque", async () => {
    const g = gh();
    const first = await projectTurn({ mode: "interview", message: "entretien", history: [], lang: "fr", session: null, ref: REF, pasted: null, answering: false }, { fetch: g.fetch, env: AI_OFF });
    const history = [{ role: "assistant" as const, content: [first.answer.title, first.answer.summary].join("\n") }];
    const second = await projectTurn({ mode: "interview", message: "je sais pas", history, lang: "fr", session: first.session, ref: null, pasted: null, answering: true }, { fetch: g.fetch, env: AI_OFF });
    expect(second.answer.body).toMatch(/✗ Manque/);
  });
});

describe("analyse par le LLM (cascade) et garde-fous", () => {
  const GEMINI = { GEMINI_API_KEY: "AIzaSECRETgemini123" };
  const llmReply = (text: string) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
  const route = (g: ReturnType<typeof gh>, onLlm: (body: string) => unknown) => vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    return url.includes("googleapis") ? onLlm(String(init?.body ?? "")) : g.fetch(input, init);
  }) as unknown as typeof fetch;

  it("callJson : fiche ancrée, jamais de secret ni de fichier bruité dans le prompt", async () => {
    const g = gh();
    let prompt = "";
    const f = route(g, (body) => {
      prompt = body;
      return llmReply(JSON.stringify({
        stack: [{ name: "Next.js", role: "Framework web" }, { name: "Kubernetes", role: "inventé" }],
        architecture: "App Router, bibliothèque dans src/lib.",
        keyIdeas: ["Authentification maison (src/lib/auth.ts)", "Cache distribué (src/lib/redis.ts)"],
        tradeoffsAndLimits: ["Peu de tests (tests/auth.test.ts)"],
      }));
    });
    const r = await inspectRepo(REF, "authentification", "fr", { fetch: f, env: GEMINI });
    expect(r.engine).toBe("gemini");
    expect(r.session.analysis.stack.map((s) => s.name)).toEqual(["Next.js"]);
    expect(r.session.analysis.keyIdeas).toEqual(["Authentification maison (src/lib/auth.ts)"]);
    expect(r.session.analysis.tradeoffsAndLimits).toHaveLength(1);
    expect(prompt).toContain("FICHIERS LUS");
    expect(prompt).not.toContain(SECRET);
    expect(prompt).not.toContain("node_modules");
    expect(prompt).not.toContain(".env");
  });
  it("fiche entièrement inventée : rejetée, repli sur l'analyse locale", async () => {
    const g = gh();
    const f = route(g, () => llmReply(JSON.stringify({ stack: [{ name: "Kubernetes", role: "x" }], architecture: "a", keyIdeas: ["x (src/ghost.ts)"], tradeoffsAndLimits: [] })));
    const r = await inspectRepo(REF, "", "fr", { fetch: f, env: GEMINI });
    expect(r.engine).toBe("local");
    expect(r.session.analysis.stack.map((s) => s.name)).toContain("next");
  });
  it("groundAnalysis : retire technologies et fichiers non retrouvés, rejette une fiche invalide", () => {
    const ctx = { known: new Set(["src/lib/auth.ts", "package.json"]), corpus: "next react zod src/lib/auth.ts package.json" };
    const ok = groundAnalysis({ stack: [{ name: "Next.js", role: "r" }, { name: "Redis", role: "r" }], architecture: "a", keyIdeas: ["A (src/lib/auth.ts)", "B (src/lib/redis.ts)"], tradeoffsAndLimits: ["Limite `src/ghost.ts`", "Limite sans fichier"] }, ctx);
    expect(ok.stack.map((s) => s.name)).toEqual(["Next.js"]);
    expect(ok.keyIdeas).toEqual(["A (src/lib/auth.ts)"]);
    expect(ok.tradeoffsAndLimits).toEqual(["Limite sans fichier"]);
    expect(() => groundAnalysis({ stack: [{ name: "Redis", role: "r" }], architecture: "a", keyIdeas: [], tradeoffsAndLimits: [] }, ctx)).toThrow(InvalidLlmOutput);
    expect(() => groundAnalysis({ nope: true }, ctx)).toThrow(InvalidLlmOutput);
  });
  it("entretien LLM : une seule question, lignes citant un fichier inconnu retirées", async () => {
    const g = gh();
    const first = await inspectRepo(REF, "", "fr", { fetch: g.fetch, env: AI_OFF });
    const text = "### Évaluation\n- ✓ Bon choix\n- Voir `src/ghost/file.ts` pour la suite\n### Reformulation devant un jury\nTexte.\nQuestion suivante : Pourquoi `src/lib/auth.ts` gère la session ?\nQuestion suivante : Une deuxième ?";
    const f = route(g, () => llmReply(text));
    const history = [{ role: "assistant" as const, content: "Simulation d'entretien · o/r · question 1\nPourquoi ?" }];
    const out = await projectTurn({ mode: "interview", message: "Parce que la session est serveur.", history, lang: "fr", session: first.session, ref: null, pasted: null, answering: true }, { fetch: f, env: GEMINI });
    expect(out.engine).toBe("gemini");
    expect(out.answer.title).toBe("Simulation d'entretien · o/r · question 2");
    expect(out.answer.summary).toBe("Pourquoi ce module gère la session ?");
    expect(out.answer.body).not.toContain("ghost");
    expect(out.answer.body).not.toContain("deuxième");
    expect(out.answer.body?.match(/Question suivante :/g)).toHaveLength(1);
  });
  it("stripUnknownFileClaims : garde les noms nus et les blocs de code", () => {
    const known = new Set(["src/lib/auth.ts"]);
    const r = stripUnknownFileClaims("Voir `src/lib/auth.ts`\nVoir `src/x/y.ts`\nUtilise `res.json` et Next.js\n```\nsrc/x/y.ts\n```", known);
    expect(r.removed).toBe(1);
    expect(r.text).toContain("src/lib/auth.ts");
    expect(r.text).not.toContain("Voir `src/x/y.ts`");
    expect(r.text).toContain("res.json");
  });
});

describe("code ou arborescence collés", () => {
  const TREE = "my-app/\n├── src/\n│   ├── app/\n│   │   └── page.tsx\n│   └── lib/\n│       └── auth.ts\n├── node_modules/\n│   └── x/index.js\n├── package.json\n└── README.md";
  it("reconstruit les chemins et filtre le bruit", () => {
    expect(detectPasted(TREE)?.kind).toBe("tree");
    expect(parseTreePaste(TREE)).toEqual(["src/app/page.tsx", "src/lib/auth.ts", "package.json", "README.md"]);
  });
  it("analyse sans appel réseau ; le code isolé n'est pas capté sans demande explicite", async () => {
    const f = vi.fn() as unknown as typeof fetch;
    const r = await inspectPasted({ kind: "tree", text: TREE }, "", "fr", { fetch: f, env: AI_OFF });
    expect(f).not.toHaveBeenCalled();
    expect(r.session.source).toBe("pasted");
    expect(r.session.tree).toContain("src/lib/auth.ts");
    expect(detectProjectTurn(`Voici mon arborescence\n${TREE}`, [], null)).toMatchObject({ mode: "analyze" });
    const code = "```ts\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```";
    expect(detectPasted(code)?.kind).toBe("code");
    expect(detectProjectTurn(`Corrige ce code ${code}`, [], null)).toBeNull();
    expect(detectProjectTurn(`Analyse mon code ${code}`, [], null)).toMatchObject({ mode: "analyze" });
  });
  it("la session reçue du client est revalidée (chemins dangereux refusés)", () => {
    const bad = { repo: "o/r", source: "github", analysis: { stack: [], architecture: "a", keyIdeas: [], tradeoffsAndLimits: [], inspectedFiles: [] }, tree: ["../etc/passwd"] };
    expect(projectSessionSchema.safeParse(bad).success).toBe(false);
    expect(projectSessionSchema.safeParse({ ...bad, repo: "pas un depot", tree: [] }).success).toBe(false);
  });
});

describe("intégration conversation (étudiant)", () => {
  it("trace « Inspection GitHub · owner/repo · N fichiers lus », mémoire du projet, puis entretien", async () => {
    const g = gh();
    const project = (q: ProjectQuery) => projectTurn(q, { fetch: g.fetch, env: AI_OFF });
    const deps = { simHref: () => null, project };
    const base = { targetRole: null, audience: "student" as const };
    const a = await runConversation({ ...base, message: "Analyse mon dépôt https://github.com/o/r", history: [] }, deps);
    expect(a.kind).toBe("project_analyze");
    const ins = a.tools.find((x) => x.id === "inspector")!;
    expect(ins.label).toMatch(/^Inspection GitHub · o\/r · \d+ fichiers lus$/);
    expect(ins.ok).toBe(true);
    expect(a.project?.repo).toBe("o/r");
    expect(a.suggestions.map((s) => s.label)).toContain("Simuler un entretien technique");

    const calls = g.calls.length;
    const b = await runConversation({ ...base, message: "Explique l'architecture de mon projet", history: [], project: a.project }, deps);
    expect(b.kind).toBe("project_explain");
    expect(b.project?.repo).toBe("o/r");
    expect(g.calls.length).toBe(calls);

    const c = await runConversation({ ...base, message: "Simule un entretien technique sur mon projet", history: [], project: b.project }, deps);
    expect(c.kind).toBe("project_interview");
    expect(c.answer.title).toBe("Simulation d'entretien · o/r · question 1");
    expect(c.suggestions[0].message).toBe("stop");
    expect(c.tools.map((x) => x.id)).toEqual(expect.arrayContaining(["interview"]));
  });
  it("un recruteur n'a pas accès à l'inspecteur", async () => {
    const project = vi.fn();
    const r = await runConversation({ message: "Analyse mon dépôt https://github.com/o/r", history: [], targetRole: null, audience: "company" }, { simHref: () => null, project });
    expect(project).not.toHaveBeenCalled();
    expect(r.kind).not.toMatch(/^project_/);
  });
});

describe("vue d'ensemble entretien (logique et concepts avant les fichiers)", () => {
  const RAG_FILES: Record<string, string> = {
    ...FILES,
    "package.json": '{"dependencies":{"next":"16.5.1","@supabase/supabase-js":"2.0.0","zod":"4.0.0"}}',
    "README.md": "# PFE-MATCH\nPlateforme de recrutement avec assistant RAG, cascade gemini groq mistral openrouter, quotas et tokens.",
    "src/lib/llm.ts": "// cascade gemini -> groq -> mistral -> openrouter, cooldown quota, tokens\nexport async function callLlm() {}",
  };
  const GEMINI = { GEMINI_API_KEY: "AIzaSECRETgemini123" };
  const llmReply = (text: string) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
  const base = { history: [], lang: "fr" as const, pasted: null, answering: false, ref: null };

  it("détection : le détail technique n'est servi que sur demande explicite", () => {
    for (const m of ["Montre-moi le code", "Quel fichier gère l'auth ?", "Entre dans les détails techniques", "show me the code", "Où est la fonction de score ?"]) expect(wantsCodeDetail(m), m).toBe(true);
    for (const m of ["Comment fonctionne mon projet ?", "Pourquoi 4 API de LLM en cascade ?", "C'est quoi le RAG dans ce projet ?", "Explique la fonctionnalité de recherche"]) expect(wantsCodeDetail(m), m).toBe(false);
  });
  it("sans LLM : idée et flux, briques et pourquoi, résumé oral ; concepts observés ; aucun fichier ni code", async () => {
    const g = gh({ files: RAG_FILES });
    const first = await projectTurn({ ...base, mode: "analyze", message: "analyse https://github.com/o/r", session: null, ref: REF }, { fetch: g.fetch, env: AI_OFF });
    const out = await projectTurn({ ...base, mode: "explain", message: "Comment fonctionne mon projet ? Pourquoi 4 LLM en cascade et c'est quoi le RAG ?", session: first.session }, { fetch: g.fetch, env: AI_OFF });
    const body = out.answer.body ?? "";
    expect(body.indexOf("### Vue d'ensemble")).toBe(0);
    expect(body.indexOf("### Les briques clés et le pourquoi")).toBeGreaterThan(0);
    expect(body.indexOf("### Version prête pour l'entretien (30–45 secondes)")).toBeGreaterThan(body.indexOf("### Les briques"));
    expect(body).toContain("Le RAG, c'est récupérer d'abord les bonnes données");
    expect(body).toMatch(/plusieurs fournisseurs de LLM/i);
    expect(body).toMatch(/tokens/);
    expect(body).not.toMatch(/```/);
    expect(body).not.toMatch(/\b[\w-]+\/[\w.-]+\.(ts|tsx|json|sql|md)\b|\.(ts|tsx|sql)\b|README|package\.json/);
    expect(out.answer.summary).not.toMatch(/^#/);
  });
  it("sur demande de détail : fichiers et extraits autorisés", async () => {
    const g = gh({ files: RAG_FILES });
    const first = await projectTurn({ ...base, mode: "analyze", message: "analyse", session: null, ref: REF }, { fetch: g.fetch, env: AI_OFF });
    const out = await projectTurn({ ...base, mode: "explain", message: "Quel fichier gère l'authentification ?", session: first.session }, { fetch: g.fetch, env: AI_OFF });
    expect(out.answer.body).toMatch(/src\/lib\/auth\.ts/);
  });
  it("LLM : une réponse qui liste des fichiers ou du code est nettoyée en vue d'ensemble, mais pas en mode détail", async () => {
    const g = gh({ files: RAG_FILES });
    const first = await projectTurn({ ...base, mode: "analyze", message: "analyse", session: null, ref: REF }, { fetch: g.fetch, env: AI_OFF });
    const dirty = "### Vue d'ensemble\nDans `src/lib/llm.ts`, la fonction callLlm appelle les modèles.\nLes questions passent par un assistant qui récupère les données puis rédige la réponse (src/lib/llm.ts).\n```ts\nexport async function callLlm() {}\n```\n### Les briques clés et le pourquoi\n- La cascade garde le service disponible quand un quota est atteint.\n### À dire à l'oral\nMon projet répond à partir de données réelles, avec repli en cas de panne. Voilà.";
    const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => String(input).includes("googleapis") ? llmReply(dirty) : g.fetch(input, init)) as unknown as typeof fetch;
    const overview = await projectTurn({ ...base, mode: "explain", message: "Comment fonctionne le projet ?", session: first.session }, { fetch: f, env: GEMINI });
    expect(overview.engine).toBe("gemini");
    expect(overview.answer.body).not.toMatch(/llm\.ts|```|callLlm/);
    expect(overview.answer.body).toContain("La cascade garde le service disponible");
    expect(overview.answer.body?.startsWith("### Vue d'ensemble")).toBe(true);
    const detail = await projectTurn({ ...base, mode: "explain", message: "Montre-moi le code de la cascade", session: first.session }, { fetch: f, env: GEMINI });
    expect(detail.answer.body).toContain("src/lib/llm.ts");
  });
  it("prompt LLM : vue d'ensemble sans fichiers ; détail seulement sur demande", async () => {
    const g = gh({ files: RAG_FILES });
    const first = await projectTurn({ ...base, mode: "analyze", message: "analyse", session: null, ref: REF }, { fetch: g.fetch, env: AI_OFF });
    const bodies: string[] = [];
    const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => { if (String(input).includes("googleapis")) { bodies.push(String(init?.body)); return llmReply("### L'idée et le flux\nUne plateforme qui relie des étudiants à des offres.\n### Les briques clés et le pourquoi\n- Un moteur de score pour classer les offres.\n### À dire à l'oral\nMon projet classe les offres."); } return g.fetch(input, init); }) as unknown as typeof fetch;
    await projectTurn({ ...base, mode: "explain", message: "Comment ça marche ?", session: first.session }, { fetch: f, env: GEMINI });
    await projectTurn({ ...base, mode: "explain", message: "Entre dans les détails techniques", session: first.session }, { fetch: f, env: GEMINI });
    expect(bodies[0]).toContain("INTERDIT par défaut");
    expect(bodies[1]).not.toContain("INTERDIT par défaut");
    expect(bodies[1]).toContain("détail technique");
  });
  it("entretien local : questions de compréhension et de concepts, jamais de nom de fichier", async () => {
    const g = gh({ files: RAG_FILES });
    const first = await projectTurn({ ...base, mode: "analyze", message: "analyse", session: null, ref: REF }, { fetch: g.fetch, env: AI_OFF });
    const qs = projectQuestions(first.session!, "fr");
    expect(qs[0]).toMatch(/trajet d'une requête de bout en bout/);
    expect(qs.some((q) => /RAG/.test(q))).toBe(true);
    expect(qs.some((q) => /plusieurs fournisseurs de LLM en cascade/.test(q))).toBe(true);
    for (const q of qs) expect(stripCodeAndPaths(q), q).toBe(q);
    const itw = await projectTurn({ ...base, mode: "interview", message: "entretien technique", session: first.session }, { fetch: g.fetch, env: AI_OFF });
    expect(itw.answer.summary).toBe(qs[0]);
  });
  it("version prête pour l'entretien : 30 à 45 secondes à l'oral, sans fichier", async () => {
    const g = gh({ files: RAG_FILES });
    const first = await projectTurn({ ...base, mode: "analyze", message: "analyse", session: null, ref: REF }, { fetch: g.fetch, env: AI_OFF });
    const out = await projectTurn({ ...base, mode: "explain", message: "Pourquoi 4 LLM en cascade ?", session: first.session }, { fetch: g.fetch, env: AI_OFF });
    const oral = (out.answer.body ?? "").split("### Version prête pour l'entretien (30–45 secondes)\n")[1].split("\n")[0];
    const words = oral.split(/\s+/).filter(Boolean).length;
    expect(words).toBeGreaterThanOrEqual(45);
    expect(words).toBeLessThanOrEqual(130);
    expect(stripCodeAndPaths(oral)).toBe(oral.trim());
    // La brique demandée (cascade) passe en premier dans les briques clés.
    expect(out.answer.body?.split("### Les briques clés et le pourquoi\n")[1]).toMatch(/^- Plusieurs fournisseurs de LLM/);
  });
  it("entretien sur 3 tours : une seule question à chaque fois, questions différentes, jamais de fichier", async () => {
    const g = gh({ files: RAG_FILES });
    const deps = { fetch: g.fetch, env: AI_OFF };
    let session = (await projectTurn({ ...base, mode: "analyze", message: "analyse", session: null, ref: REF }, deps)).session;
    let history: { role: "user" | "assistant"; content: string }[] = [];
    const asked: string[] = [];
    for (let i = 0; i < 3; i++) {
      const out = await projectTurn({ ...base, mode: "interview", message: i === 0 ? "entretien technique" : "Je choisis la cascade parce que les quotas gratuits se bloquent, avec un repli local ; limite : coût.", history, session, answering: i > 0 }, deps);
      session = out.session;
      expect(out.answer.title).toBe(`Simulation d'entretien · o/r · question ${i + 1}`);
      expect(out.answer.body?.match(/Question suivante :/g)).toHaveLength(1);
      // Le nom du dépôt (o/r) n'est pas un fichier : on le neutralise avant de chercher des chemins.
      const body = (out.answer.body ?? "").replaceAll("o/r", "le dépôt");
      expect(stripCodeAndPaths(body)).toBe(body.trim());
      asked.push(out.answer.summary);
      history = [...history, { role: "user", content: "x" }, { role: "assistant", content: [out.answer.title, out.answer.summary, out.answer.body ?? ""].join("\n") }];
    }
    expect(new Set(asked).size).toBe(3);
  });  it("entretien LLM : chemins et code retirés de la question comme de l'évaluation", async () => {
    const g = gh({ files: RAG_FILES });
    const first = await projectTurn({ ...base, mode: "analyze", message: "analyse", session: null, ref: REF }, { fetch: g.fetch, env: AI_OFF });
    const text = "### Évaluation\n- ✓ Bonne idée\n- Il manque l'explication de `src/lib/llm.ts`\n```ts\ncallLlm()\n```\nQuestion suivante : Que se passe-t-il quand un fournisseur atteint son quota ?";
    const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => String(input).includes("googleapis") ? llmReply(text) : g.fetch(input, init)) as unknown as typeof fetch;
    const history = [{ role: "assistant" as const, content: "Simulation d'entretien · o/r · question 1\nPourquoi ?" }];
    const out = await projectTurn({ ...base, mode: "interview", message: "Parce que les quotas se bloquent.", history, session: first.session, answering: true }, { fetch: f, env: GEMINI });
    expect(out.answer.body).not.toMatch(/llm\.ts|```|callLlm/);
    expect(out.answer.body).toContain("Bonne idée");
    expect(out.answer.summary).toBe("Que se passe-t-il quand un fournisseur atteint son quota ?");
  });
});

describe("garde-fou : offres de test exclues du marché", () => {
  const offer = (title: string, company: string | null) => ({ id: title + company, title, company }) as unknown as RecommendedOffer;
  const TEST = [offer("PFE P13 1", "P13 d5b16104"), offer("pfe p13 2", "Acme"), offer("Data Engineer", "P13 a8ee1f39"), offer("Développeur Web PFE 91741148", "P14 91741148")];
  it("motifs de titre et d'entreprise de test", () => {
    for (const v of ["PFE P13 1", "pfe  P9", "P13 d5b16104", "P14 91741148", "p12 6920597a"]) expect(looksLikeTestIdentifier(v), v).toBe(true);
    for (const v of ["Data Engineer", "OCP Group", "P2P Lending", "PFE Cloud Python", "Capgemini Maroc", "", null]) expect(looksLikeTestIdentifier(v), String(v)).toBe(false);
    expect(isTestOffer({ title: "Stage Data", company: "P13 d5b16104" })).toBe(true);
    expect(isTestOffer({ title: "Stage Data", company: "OCP" })).toBe(false);
  });
  it("titres « PFE closed », suffixe hexadécimal et entreprises « Test (xxxx) » ; les vraies offres sont épargnées", () => {
    for (const title of ["PFE closed", "pfe  CLOSED", "PFE java c9c3d186", "PFE python c9c3d186", "Data Engineer PFE 91741148"]) expect(isTestOffer({ title, company: "OCP" }), title).toBe(true);
    for (const company of ["Test (5849b5)", "test(abc)", "Test ("]) expect(isTestOffer({ title: "Stage", company }), company).toBe(true);
    for (const title of ["DATA JUNIOR (pfe)", "Stagiaire Data", "PFE closed loop control", "Architecte facade", "Ingénieur DevOps decade", "Stage 2025", "Cloud Engineer AWS"]) expect(isTestOffer({ title, company: "ADAPTIVE IT" }), title).toBe(false);
    for (const company of ["ADAPTIVE IT", "Testing Corp", "Contest Labs", "OCP Group"]) expect(isTestOffer({ title: "DATA JUNIOR (pfe)", company }), company).toBe(false);
  });
  it("withRealCompany / withoutTestOffers retirent le bruit sans toucher aux vraies offres", () => {
    const real = offer("Ingénieur Cloud", "OCP Group");
    expect(withRealCompany([...TEST, real]).map((o) => o.title)).toEqual(["Ingénieur Cloud"]);
    expect(withoutTestOffers([...TEST, real])).toEqual([real]);
  });
  it("recherche et statistiques du marché ignorent les offres de test", () => {
    const ref = { cities: [] as string[], skills: [] };
    expect(searchOffers(TEST, { tools: [], compare: false, gap: false } as never).total).toBe(0);
    expect(marketStats(TEST, "marché", ref).total).toBe(0);
  });
});

/* ------------------------------ Routage sémantique d'intention, session collante, résolution du dépôt ------------------------------ */

describe("routage sémantique : projet vs profil vs recommandations", () => {
  const GEMINI = { GEMINI_API_KEY: "AIzaSECRETgemini123" };
  const BASE = { history: [] as { role: "user" | "assistant"; content: string }[], targetRole: null, audience: "student" as const };
  const toolsSpy = () => vi.fn(() => { throw new Error("outil plateforme appelé à tort"); });
  /** GitHub mocké : la liste /users/{u}/repos + le dépôt « o/r » servi sous le nom owner/target. */
  function ghUser(repos: string[], owner = "youssef", target = "Ressurect") {
    const g = gh();
    const calls: string[] = [];
    const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith(`https://api.github.com/users/${owner}/repos`)) return new Response(JSON.stringify(repos.map((name) => ({ name, private: false }))), { status: 200, headers: { "content-type": "application/json" } });
      return g.fetch(url.replace(`${owner}/${target}`, "o/r"), init);
    });
    return { fetch: fn as unknown as typeof fetch, calls };
  }
  const minimalReco = { role: "cloud_devops", mode: "exact", matched: 1, totalOffers: 1, radarHistory: false, offers: [], keySkills: [], certifications: [], projects: [], trends: [], roadmap: [] };
  const roleTools = () => ({
    getStudentProfileSummary: async () => ({ applications: [], skills: [], projects: [], certifications: [], experiences: 0, experienceMonths: 0 }),
    getRoleRecommendationsTool: async () => minimalReco,
    runWhatIfSimulationTool: async () => { throw new Error("pas de simulation"); },
  });
  const llmOutcome = (intent: string, extra: Record<string, unknown> = {}): IntentOutcome => ({
    result: { intent, targetRepoOrProjectName: null, focusTopic: null, wantsCodeDetail: false, confidence: 0.9, shortReasoning: "mock", ...extra } as IntentOutcome["result"],
    source: "llm", provider: "gemini", ms: 12, fallbackReason: null, llmDown: false, attempts: [],
  });
  const sessionOf = async () => (await inspectRepo(REF, "", "fr", { fetch: gh().fetch, env: AI_OFF })).session;

  it("« rentre à mon profil git hub … projet ressurect » : résout le dépôt via /users/{username}/repos, Inspection GitHub, jamais profile", async () => {
    const u = ghUser(["autre-projet", "Ressurect", "notes"]);
    const makeTools = toolsSpy();
    const project = (q: ProjectQuery) => projectTurn(q, { fetch: u.fetch, env: AI_OFF, githubUsername: async () => "youssef", profileUrls: async () => [] });
    const r = await runConversation({ ...BASE, message: "je veux que tu rentre à mon profil git hub et tu donne une bonne analyse du projet ressurect" }, { simHref: () => null, makeTools: makeTools as never, project });
    expect(r.kind).toBe("project_analyze");
    expect(r.routing).toMatchObject({ intent: "inspect_repo", source: "local", route: "project", target: "ressurect" });
    expect(u.calls.some((c) => c.startsWith("https://api.github.com/users/youssef/repos?per_page=100"))).toBe(true);
    const ins = r.tools.find((t) => t.id === "inspector" && t.label.startsWith("Inspection GitHub"));
    expect(ins?.label).toMatch(/^Inspection GitHub · youssef\/Ressurect · \d+ fichiers lus$/);
    expect(ins?.ok).toBe(true);
    expect(ins?.detail).toMatch(/fichiers lus · analyse locale · \d+ ms/);
    expect(r.tools.some((t) => t.label.startsWith("Recherche du dépôt · ressurect → youssef/Ressurect"))).toBe(true);
    expect(r.tools.map((t) => t.id)).not.toContain("profile");
    expect(r.tools.map((t) => t.id)).not.toContain("role");
    expect(makeTools).not.toHaveBeenCalled();
    expect(r.project?.repo).toBe("youssef/Ressurect");
  });
  it("même si le LLM répond « profile_summary », le garde-fou garde la priorité au dépôt", async () => {
    const u = ghUser(["Ressurect"]);
    const makeTools = toolsSpy();
    const r = await runConversation({ ...BASE, message: "regarde mon git hub, projet ressurect" }, {
      simHref: () => null, makeTools: makeTools as never, classify: async () => llmOutcome("profile_summary"),
      project: (q) => projectTurn(q, { fetch: u.fetch, env: AI_OFF, githubUsername: async () => "youssef" }),
    });
    expect(r.kind).toMatch(/^project_/);
    expect(makeTools).not.toHaveBeenCalled();
    expect(r.routing?.reasoning).toMatch(/garde-fou/);
  });
  it("nom résolu d'abord dans student_projects.source_url, sans interroger /users", async () => {
    const u = ghUser(["x"]);
    const out = await projectTurn({ mode: "analyze", message: "analyse le projet ressurect", history: [], lang: "fr", session: null, ref: null, pasted: null, answering: false, projectName: "ressurect" }, {
      fetch: u.fetch, env: AI_OFF, profileUrls: async () => ["https://github.com/o/r-ressurect", "https://example.com"], githubUsername: async () => "youssef",
    });
    expect(u.calls.some((c) => c.includes("/users/"))).toBe(false);
    expect(out.traces.some((t) => t.label.includes("ressurect → o/r-ressurect"))).toBe(true);
  });
  it("plusieurs ou aucun dépôt : demande l'URL en listant les dépôts publics, sans inspecter", async () => {
    const q = (name: string): ProjectQuery => ({ mode: "analyze", message: `analyse ${name}`, history: [], lang: "fr", session: null, ref: null, pasted: null, answering: false, projectName: name });
    const many = ghUser(["ressurect-api", "ressurect-web", "autre"]);
    const a = await projectTurn(q("ressurect"), { fetch: many.fetch, env: AI_OFF, githubUsername: async () => "youssef" });
    expect(a.answer.title).toBe("Quel dépôt ?");
    expect(a.answer.summary).toMatch(/Plusieurs dépôts[\s\S]*youssef\/ressurect-api[\s\S]*youssef\/ressurect-web[\s\S]*URL exacte/);
    expect(a.session).toBeNull();
    const none = ghUser(["alpha", "beta"]);
    const b = await projectTurn(q("zebulon"), { fetch: none.fetch, env: AI_OFF, githubUsername: async () => "youssef" });
    expect(b.answer.summary).toMatch(/Aucun dépôt public ne correspond[\s\S]*youssef\/alpha[\s\S]*youssef\/beta/);
    expect(none.calls.some((c) => c.includes("/git/trees/"))).toBe(false);
    const noUser = await projectTurn(q("zebulon"), { fetch: none.fetch, env: AI_OFF });
    expect(noUser.answer.summary).toMatch(/nom d'utilisateur GitHub/);
  });
  it("tolère une faute de frappe dans le nom (« resurect » → « Resurrect »)", async () => {
    const u = ghUser(["Resurrect", "autre"], "youssef", "Resurrect");
    const out = await projectTurn({ mode: "analyze", message: "analyse resurectt", history: [], lang: "fr", session: null, ref: null, pasted: null, answering: false, projectName: "resurectt" }, { fetch: u.fetch, env: AI_OFF, githubUsername: async () => "youssef" });
    expect(out.session?.repo).toBe("youssef/Resurrect");
  });

  const Q2 = "donne c quoi l'objectif du projet et donne plus d'idée sur les technologies integres";
  it("objectif + technologies + idées, AVEC session projet : projectTurn, jamais role, sans liste de fichiers", async () => {
    const session = await sessionOf();
    const makeTools = toolsSpy();
    const generate = vi.fn();
    const mentor = vi.fn();
    const project = vi.fn((q: ProjectQuery) => projectTurn(q, { fetch: gh().fetch, env: AI_OFF }));
    const r = await runConversation({ ...BASE, targetRole: "cloud_devops", message: Q2, project: session }, { simHref: () => null, makeTools: makeTools as never, project, generate, mentor });
    expect(r.kind).toMatch(/^project_/);
    expect(project).toHaveBeenCalledTimes(1);
    for (const spy of [makeTools, generate, mentor]) expect(spy).not.toHaveBeenCalled();
    expect(r.tools.map((t) => t.label)).not.toContain("Recommandations par poste");
    const body = r.answer.body ?? "";
    expect(body).toMatch(/### L'objectif/);
    expect(body).toMatch(/### Les technologies et leur rôle/);
    expect(body).toMatch(/### Pistes d'amélioration concrètes/);
    expect(body).toMatch(/Rôle ici/);
    expect(body).toMatch(/bonne pratique générale, non observée dans le dépôt|constat dans le dépôt/);
    expect(body).not.toMatch(/```|README|package\.json|\b[\w-]+\/[\w.-]+\.(ts|tsx|json|sql|md)\b|\.(ts|tsx|sql)\b/);
  });
  it("même message SANS session projet : demande quel projet analyser, jamais « Recommandations par poste »", async () => {
    const makeTools = toolsSpy();
    const generate = vi.fn();
    const project = vi.fn();
    const r = await runConversation({ ...BASE, targetRole: "cloud_devops", message: Q2 }, { simHref: () => null, makeTools: makeTools as never, project, generate });
    expect(r.kind).toBe("project_clarify");
    expect(r.answer.summary).toMatch(/lien GitHub[\s\S]*nom du projet/);
    expect(r.tools.map((t) => t.label)).not.toContain("Recommandations par poste");
    for (const spy of [makeTools, generate, project]) expect(spy).not.toHaveBeenCalled();
    expect(r.routing).toMatchObject({ route: "ask_project" });
  });
  it("session collante : les questions de suivi restent sur le projet ; seule une rupture explicite en sort", async () => {
    const session = await sessionOf();
    const makeTools = toolsSpy();
    const generate = vi.fn(async () => null);
    const project = vi.fn((q: ProjectQuery) => projectTurn(q, { fetch: gh().fetch, env: AI_OFF }));
    const deps = { simHref: () => null, makeTools: makeTools as never, project, generate };
    for (const m of ["c'est quoi l'objectif ?", "explique les technologies", "donne plus d'idées", "comment ça marche ?", "quelles limites ?", "explique mieux"]) {
      const r = await runConversation({ ...BASE, message: m, project: session }, deps);
      expect(r.kind, m).toMatch(/^project_/);
    }
    expect(makeTools).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    for (const m of ["Quelles offres PFE en data ?", "Et si j'ajoute Docker, mon score change ?", "Quelles certifications pour le cloud ?"]) {
      const r = await runConversation({ ...BASE, message: m, project: session }, { ...deps, makeTools: (() => roleTools()) as never });
      expect(r.kind, m).not.toMatch(/^project_/);
    }
  });
  it("le classifieur LLM ne fait pas sortir de la session sur un suivi ; une rupture LLM sûre en sort", async () => {
    const session = await sessionOf();
    const stay = await routeStudentTurn({ message: "et pour la sécurité ?", history: [], session, targetRole: null }, { classify: async () => llmOutcome("profile_summary", { confidence: 0.3 }) });
    expect(stay.route.kind).toBe("project");
    const leave = await routeStudentTurn({ message: "où je me situe face au marché ?", history: [], session, targetRole: null }, { classify: async () => llmOutcome("market_search", { confidence: 0.9 }) });
    expect(leave.route.kind).toBe("legacy");
    const other = await routeStudentTurn({ message: "analyse aussi le projet autrerepo", history: [], session, targetRole: null }, { classify: async () => llmOutcome("inspect_repo", { targetRepoOrProjectName: "autrerepo" }) });
    expect(other.route).toMatchObject({ kind: "project", turn: { mode: "analyze", name: "autrerepo" } });
  });
  it("« idées de projets PFE pour Cloud / DevOps » reste une recommandation (career_recommendations → role)", async () => {
    const project = vi.fn();
    const r = await runConversation({ ...BASE, targetRole: "cloud_devops", message: "donne-moi des idées de projets PFE pour Cloud / DevOps" }, { simHref: () => null, makeTools: (() => roleTools()) as never, project });
    expect(r.kind).toBe("role");
    expect(r.routing?.intent).toBe("career_recommendations");
    expect(r.tools.map((t) => t.label)).toContain("Recommandations par poste");
    expect(project).not.toHaveBeenCalled();
    expect(localIntent({ message: "des idées de projets pour CI/CD", history: [], hasActiveProject: false, activeRepo: null, targetRole: null }).intent).toBe("career_recommendations");
  });
  it("routeur local : singulier = projet existant, pluriel / marché = recommandations ; « git hub » normalisé", () => {
    const q = (message: string, hasActiveProject = false) => localIntent({ message, history: [], hasActiveProject, activeRepo: hasActiveProject ? "o/r" : null, targetRole: null });
    expect(fixGithubTypos("mon git hub et mon Git-Hub")).toBe("mon github et mon github");
    expect(q("à quoi sert ce projet ?").intent).toBe("explain_project");
    expect(q("quelles sont les technologies intégrées ?").intent).toBe("explain_project");
    expect(q("explique mieux", true).intent).toBe("explain_project");
    expect(q("analyse mon profil git hub").intent).toBe("inspect_repo");
    expect(q("mon profil github").intent).not.toBe("profile_summary");
    expect(q("résume mon profil").intent).toBe("profile_summary");
    expect(q("idées de projets pour Cloud/DevOps").intent).toBe("career_recommendations");
    expect(q("quelles offres de stage en data ?").intent).toBe("market_search");
    expect(q("et si j'obtiens AZ-900 ?").intent).toBe("whatif_simulation");
    expect(q("simule un entretien sur mon projet", true).intent).toBe("project_interview");
    expect(q("bonjour").intent).toBe("clarify");
  });
});

describe("classifieur d'intention LLM (callTool + zod, budget borné, repli propre)", () => {
  const GEMINI = { GEMINI_API_KEY: "AIzaSECRETgemini123" };
  const query = (message: string, o: Partial<IntentQuery> = {}): IntentQuery => ({ message, history: [], hasActiveProject: false, activeRepo: null, targetRole: null, ...o });
  const geminiCall = (args: unknown) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ functionCall: { name: "classify_intent", args } }] } }] }) });
  const fetchWith = (args: unknown) => vi.fn(async () => geminiCall(args)) as unknown as typeof fetch;
  const valid = { intent: "explain_project", targetRepoOrProjectName: "", focusTopic: "objectif", wantsCodeDetail: false, confidence: 0.92, shortReasoning: "veut l'objectif" };

  it("sortie valide : schéma zod, champs vides => null, prompt avec historique, session et poste", async () => {
    const f = fetchWith(valid);
    const o = await classifyIntent(query("c quoi l'objectif ?", { hasActiveProject: true, activeRepo: "o/r", targetRole: "cloud_devops", history: [{ role: "assistant", content: "Analyse · o/r" }] }), { env: GEMINI, fetch: f });
    expect(o).toMatchObject({ source: "llm", provider: "gemini", fallbackReason: null, llmDown: false });
    expect(o.result).toEqual({ ...valid, targetRepoOrProjectName: null });
    const body = JSON.parse(String((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body));
    expect(body.generationConfig.temperature).toBe(0);
    expect(body.tools[0].functionDeclarations[0].name).toBe("classify_intent");
    const prompt = body.contents[0].parts[0].text as string;
    expect(prompt).toContain("MESSAGE : c quoi l'objectif ?");
    expect(prompt).toContain("PROJET_ACTIF : oui (o/r)");
    expect(prompt).toContain("Cloud / DevOps");
    expect(prompt).toContain("Analyse · o/r");
  });
  it("sortie invalide (intention inconnue, confiance hors bornes) : rejetée par zod, repli local avec motif", async () => {
    const o = await classifyIntent(query("analyse mon git hub"), { env: GEMINI, fetch: fetchWith({ ...valid, intent: "banana" }) });
    expect(o.source).toBe("local");
    expect(o.fallbackReason).toMatch(/Gemini : arguments invalides/);
    expect(o.result.intent).toBe("inspect_repo");
    const o2 = await classifyIntent(query("bonjour"), { env: GEMINI, fetch: fetchWith({ ...valid, confidence: 3 }) });
    expect(o2.source).toBe("local");
  });
  it("wantsCodeDetail : jamais vrai sans demande explicite ; toujours vrai si le code est demandé", async () => {
    const lies = await classifyIntent(query("explique le projet"), { env: GEMINI, fetch: fetchWith({ ...valid, wantsCodeDetail: true }) });
    expect(lies.result.wantsCodeDetail).toBe(false);
    const asked = await classifyIntent(query("quel fichier gère le RAG et montre le code ?", { hasActiveProject: true, activeRepo: "o/r" }), { env: GEMINI, fetch: fetchWith({ ...valid, wantsCodeDetail: false }) });
    expect(asked.result.wantsCodeDetail).toBe(true);
    expect(localIntent(query("quel fichier gère le RAG et montre le code ?", { hasActiveProject: true, activeRepo: "o/r" })).wantsCodeDetail).toBe(true);
    expect(localIntent(query("comment fonctionne mon projet ?", { hasActiveProject: true, activeRepo: "o/r" })).wantsCodeDetail).toBe(false);
  });
  it("repli explicite : 404 modèle, 429 quota, 402, réseau, clé absente : motif exact, jamais d'exception", async () => {
    const status = (code: number) => vi.fn(async () => ({ ok: false, status: code, text: async () => "boom", headers: new Headers() })) as unknown as typeof fetch;
    expect((await classifyIntent(query("x"), { env: GEMINI, fetch: status(404) })).fallbackReason).toMatch(/Gemini : modèle inaccessible \(404\)/);
    resetCooldowns();
    expect((await classifyIntent(query("x"), { env: GEMINI, fetch: status(429) })).fallbackReason).toMatch(/quota \/ rate limit \(429\)/);
    resetCooldowns();
    expect((await classifyIntent(query("x"), { env: GEMINI, fetch: status(402) })).fallbackReason).toMatch(/HTTP 402/);
    resetCooldowns();
    const net = vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect((await classifyIntent(query("x"), { env: GEMINI, fetch: net })).fallbackReason).toMatch(/réseau/);
    const none = await classifyIntent(query("x"), { env: {} });
    expect(none).toMatchObject({ source: "local", llmDown: true });
    expect(none.fallbackReason).toMatch(/aucune clé API/);
  });
  it("délai dépassé : le classifieur rend la main vite (timeout court), puis la pause évite de réessayer", async () => {
    const hang = vi.fn((_: unknown, init?: RequestInit) => new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("abort"), { name: "AbortError" }))))) as unknown as typeof fetch;
    const t0 = Date.now();
    const o = await classifyIntent(query("analyse mon dépôt"), { env: GEMINI, fetch: hang, timeoutMs: 60 });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(o.source).toBe("local");
    expect(o.fallbackReason).toMatch(/délai dépassé/);
  });
  it("budget global : plusieurs fournisseurs lents ne cumulent pas leurs délais", async () => {
    const hang = vi.fn((_: unknown, init?: RequestInit) => new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("abort"), { name: "AbortError" }))))) as unknown as typeof fetch;
    const env = { ...GEMINI, MISTRAL_API_KEY: "mkey-xxxxxxxxxxxx", OPENROUTER_API_KEY: "sk-or-xxxxxxxxxxxx" };
    const t0 = Date.now();
    const o = await classifyIntent(query("x"), { env, fetch: hang, timeoutMs: 5_000, deadlineMs: 200 });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(o.source).toBe("local");
    expect(o.fallbackReason).toMatch(/budget/);
    // Un délai raccourci par le budget n'est pas une panne du fournisseur : aucune pause.
    expect(cooldownState()).toEqual({});
  });
  it("tous les fournisseurs en pause : renonce aussitôt (aucun appel réseau)", async () => {
    const f = fetchWith(valid);
    const down = vi.fn(async () => ({ ok: false, status: 429, text: async () => "quota", headers: new Headers() })) as unknown as typeof fetch;
    await classifyIntent(query("x"), { env: GEMINI, fetch: down });
    const o = await classifyIntent(query("x"), { env: GEMINI, fetch: f });
    expect(f).not.toHaveBeenCalled();
    expect(o).toMatchObject({ source: "local", llmDown: true });
    expect(o.fallbackReason).toMatch(/Gemini en pause/);
  });
});

describe("demande explicite de code : chemins et code conservés", () => {
  it("« quel fichier gère le RAG et montre le code ? » : wantsCodeDetail, hint transmis, chemins dans la réponse", async () => {
    const session = (await inspectRepo(REF, "", "fr", { fetch: gh().fetch, env: AI_OFF })).session;
    const msg = "quel fichier gère le RAG et montre le code ?";
    const decision = await routeStudentTurn({ message: msg, history: [], session, targetRole: null }, {});
    expect(decision.route).toMatchObject({ kind: "project", turn: { mode: "explain", hint: { wantsCodeDetail: true } } });
    expect(wantsCodeDetail(msg)).toBe(true);
    const turn = (decision.route as { kind: "project"; turn: { hint: ProjectQuery["hint"] } }).turn;
    const out = await projectTurn({ mode: "explain", message: msg, history: [], lang: "fr", session, ref: null, pasted: null, answering: false, hint: turn.hint }, { fetch: gh().fetch, env: AI_OFF });
    expect(out.answer.body).toContain("src/lib/llm.ts");
    // Même demande, sans « code » ni « fichier » : la vue d'ensemble reste sans chemin.
    const plain = await projectTurn({ mode: "explain", message: "explique le RAG", history: [], lang: "fr", session, ref: null, pasted: null, answering: false, hint: { intent: "explain_project", focusTopic: "RAG", wantsCodeDetail: false } }, { fetch: gh().fetch, env: AI_OFF });
    expect(plain.answer.body).not.toMatch(/src\/lib\/llm\.ts|```/);
  });
  it("prompts : forme adaptative, honnêteté, technologies (c'est quoi / rôle / pourquoi), aucune offre plateforme", async () => {
    const { PROJECT_COACH_PROMPT, INTENT_CLASSIFIER_PROMPT } = await import("@/config/ai");
    for (const needle of ["ciblée", "globale", "améliorations", "### Vue d'ensemble", "### Les briques clés et le pourquoi", "### Limites et pistes d'amélioration concrètes", "### Version prête pour l'entretien (30–45 secondes)", "bonne pratique générale", "JAMAIS", "LOGIQUE D'ABORD", "c'est quoi", "pourquoi ce choix"]) expect(PROJECT_COACH_PROMPT).toContain(needle);
    for (const needle of ["inspect_repo", "career_recommendations", "git hub", "PROJET_ACTIF", "wantsCodeDetail"]) expect(INTENT_CLASSIFIER_PROMPT).toContain(needle);
  });
  it("entretien : un seul « Question suivante », Points forts / Ce qui manque / Reformulation niveau ingénieur", async () => {
    const session = (await inspectRepo(REF, "", "fr", { fetch: gh().fetch, env: AI_OFF })).session;
    const first = await projectTurn({ mode: "interview", message: "simule un entretien", history: [], lang: "fr", session, ref: null, pasted: null, answering: false }, { fetch: gh().fetch, env: AI_OFF });
    const second = await projectTurn({ mode: "interview", message: "J'ai choisi Next parce que c'est plus simple, avec 2 pages.", history: [{ role: "assistant", content: `${first.answer.title}\n${first.answer.body}` }], lang: "fr", session, ref: null, pasted: null, answering: true }, { fetch: gh().fetch, env: AI_OFF });
    const body = second.answer.body ?? "";
    for (const h of ["### Points forts", "### Ce qui manque", "### Reformulation niveau ingénieur"]) expect(body).toContain(h);
    expect(body.match(/Question suivante\s*:/g)?.length).toBe(1);
  });
});