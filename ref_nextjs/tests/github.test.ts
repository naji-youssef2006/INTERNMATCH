import { describe, expect, it } from "vitest";
import { analyzeRepository, GitHubHttpError, isCacheFresh, type GitHubApi, type TreeEntry } from "@/lib/github/analyze";
import { detectEvidence, type EvidenceRule } from "@/lib/github/detect";
import { extractDependencies, parseGradle, parsePom, parsePyproject, parseRequirements } from "@/lib/github/deps";
import { detectSourceType, parseGitHubUrl } from "@/lib/github/url";
import { readCsv } from "@/lib/import/run";

// Règles réelles du seed, identifiées par étiquette pour les tests.
const RULES: EvidenceRule[] = readCsv("supabase/seed/skill_evidence_rules.csv").map((r) => ({
  skill_id: r.skill_label, signal_type: r.signal_type as EvidenceRule["signal_type"], pattern: r.pattern, strength: Number(r.strength),
}));

function fakeApi(files: Record<string, string>, opts: Partial<{ languages: Record<string, number>; private: boolean; repoError: number }> = {}): GitHubApi {
  const entries: TreeEntry[] = Object.keys(files).map((path, i) => ({ path, type: "blob", sha: `sha${i}`, size: files[path].length }));
  const bySha = Object.fromEntries(entries.map((e) => [e.sha, files[e.path]]));
  return {
    async getRepo() {
      if (opts.repoError) throw new GitHubHttpError(opts.repoError, "err");
      return { private: Boolean(opts.private), fork: false, archived: false, pushed_at: "2026-11-01T00:00:00Z", stargazers_count: 3, default_branch: "main", html_url: "x" };
    },
    getLanguages: async () => opts.languages ?? {},
    getCommitStats: async () => ({ count: 12, lastCommitAt: "2026-11-01T00:00:00Z" }),
    getContributorsCount: async () => 1,
    getTree: async () => ({ entries, truncated: false }),
    getBlobText: async (_o, _r, sha) => bySha[sha],
  };
}

describe("URL GitHub", () => {
  it("analyse owner/repo", () => {
    expect(parseGitHubUrl("https://github.com/octo/hello-world")).toEqual({ owner: "octo", repo: "hello-world" });
    expect(parseGitHubUrl("github.com/octo/repo.git")).toEqual({ owner: "octo", repo: "repo" });
    expect(parseGitHubUrl("https://github.com/octo/repo/tree/main/src")).toEqual({ owner: "octo", repo: "repo" });
  });
  it("refuse les autres hôtes et URL incomplètes", () => {
    expect(parseGitHubUrl("https://gitlab.com/a/b")).toBeNull();
    expect(parseGitHubUrl("https://github.com/octo")).toBeNull();
    expect(parseGitHubUrl("https://evil.com/github.com/a/b")).toBeNull();
  });
  it("type de source", () => {
    expect(detectSourceType("https://github.com/a/b")).toBe("github");
    expect(detectSourceType("https://gitlab.com/a/b")).toBe("gitlab");
    expect(detectSourceType("https://demo.example.ma")).toBe("demo");
  });
});

describe("dépendances", () => {
  it("requirements.txt", () => {
    expect(parseRequirements("pandas==2.0\n# c\napache_airflow[celery]>=2\n-r other.txt\npsycopg2-binary\n")).toEqual([
      "pandas", "apache-airflow", "psycopg2-binary",
    ]);
  });
  it("pyproject PEP 621 et Poetry, sans le nom du projet", () => {
    const deps = parsePyproject(`[project]
name = "pandas"
description = "Mon outil"
dependencies = [
  "fastapi>=0.1",
  "SQLAlchemy[asyncio]",
]
[tool.poetry.dependencies]
python = "^3.11"
pyspark = "^3"
`);
    expect(deps.sort()).toEqual(["fastapi", "pyspark", "sqlalchemy"]);
  });
  it("pom.xml et build.gradle", () => {
    expect(parsePom("<artifactId>spring-boot-starter-web</artifactId>")).toEqual(["spring-boot-starter-web"]);
    expect(parseGradle("implementation 'org.springframework.boot:spring-boot-starter:3.2'")).toEqual(["spring-boot-starter"]);
  });
  it("package.json", () => {
    const m = extractDependencies([{ path: "web/package.json", content: '{"dependencies":{"react":"18"},"devDependencies":{"jest":"29"}}' }]);
    expect([...m.keys()]).toEqual(["react", "jest"]);
    expect(m.get("react")).toBe("web/package.json");
  });
});

describe("détection des preuves", () => {
  it("critère d'acceptation : requirements.txt + Dockerfile => Python et Docker prouvés", async () => {
    const api = fakeApi({ "requirements.txt": "pandas\nrequests\n", Dockerfile: "FROM python:3.12", "README.md": "# Projet" });
    const r = await analyzeRepository("https://github.com/demo/pipeline", api, RULES);
    expect(r.status).toBe("ok");
    const ids = r.evidence.map((e) => e.skill_id);
    expect(ids).toContain("Python");
    expect(ids).toContain("Docker");
    expect(ids).toContain("pandas");
    expect(r.evidence.find((e) => e.skill_id === "Docker")?.signal_detail).toContain("Dockerfile");
    expect(r.meta.commits_count).toBe(12);
  });

  it("union des preuves : une compétence une seule fois, meilleure force", () => {
    const ev = detectEvidence(
      { languages: { Python: 100 }, paths: ["requirements.txt", "tests/test_a.py"], files: [], readme: null },
      [
        { skill_id: "py", signal_type: "file", pattern: "requirements.txt", strength: 0.5 },
        { skill_id: "py", signal_type: "language", pattern: "python", strength: 1 },
        { skill_id: "tests", signal_type: "folder", pattern: "tests/", strength: 0.5 },
      ],
    );
    expect(ev).toHaveLength(2);
    expect(ev.find((e) => e.skill_id === "py")?.strength).toBe(1);
  });

  it("dossiers dags/ et .github/workflows/, fichiers *.sql", () => {
    const ev = detectEvidence(
      { languages: {}, paths: ["airflow/dags/etl.py", ".github/workflows/ci.yml", "db/schema.sql"], files: [], readme: null },
      RULES,
    );
    const ids = ev.map((e) => e.skill_id);
    expect(ids).toEqual(expect.arrayContaining(["Apache Airflow", "CI/CD", "GitHub Actions", "SQL"]));
  });

  it("dépôt inexistant => unreachable, sans exception", async () => {
    const r = await analyzeRepository("https://github.com/nobody/nothing", fakeApi({}, { repoError: 404 }), RULES);
    expect(r.status).toBe("unreachable");
    expect(r.evidence).toEqual([]);
    expect(r.meta.error).toBe("dépôt introuvable ou privé");
  });

  it("limite de requêtes => unreachable", async () => {
    const r = await analyzeRepository("https://github.com/a/b", fakeApi({}, { repoError: 403 }), RULES);
    expect(r.status).toBe("unreachable");
  });

  it("dépôt privé => non analysé", async () => {
    const r = await analyzeRepository("https://github.com/a/b", fakeApi({ Dockerfile: "x" }, { private: true }), RULES);
    expect(r.status).toBe("private");
    expect(r.evidence).toEqual([]);
  });

  it("URL invalide => unreachable", async () => {
    const r = await analyzeRepository("https://example.com/x", fakeApi({}), RULES);
    expect(r.status).toBe("unreachable");
  });

  it("cache de 24 h", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const meta = { url: "https://github.com/a/b" };
    expect(isCacheFresh("2026-12-07T00:00:00Z", meta, "https://github.com/a/b/", now)).toBe(true);
    expect(isCacheFresh("2026-12-06T11:00:00Z", meta, "https://github.com/a/b", now)).toBe(false);
    expect(isCacheFresh("2026-12-07T00:00:00Z", meta, "https://github.com/a/c", now)).toBe(false);
  });
});
