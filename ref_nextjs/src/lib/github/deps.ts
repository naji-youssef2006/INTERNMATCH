/** Extraction pure des dépendances déclarées dans les fichiers de build (section 9.3). */

export type DepFile = { path: string; content: string };

const base = (p: string) => p.split("/").pop() ?? p;

/** Nom Python normalisé (PEP 503) : minuscules, '_' et '.' -> '-'. */
const py = (n: string) => n.toLowerCase().replace(/[_.]+/g, "-");

export function parseRequirements(content: string): string[] {
  const out: string[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line || line.startsWith("-")) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line);
    if (m) out.push(py(m[1]));
  }
  return out;
}

/** ']' hors des chaînes (les extras « pkg[x] » sont entre guillemets). */
const closesArray = (line: string) => line.replace(/"[^"]*"|'[^']*'/g, "").includes("]");

export function parsePyproject(content: string): string[] {
  const out = new Set<string>();
  const reqString = /["']([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:[<>=!~^;@ ][^"']*)?["']/g;
  let table = "";
  let inArray = false;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!inArray && /^\[[^\]]+\]$/.test(line)) {
      table = line.slice(1, -1).trim();
      continue;
    }
    if (inArray) {
      for (const m of line.matchAll(reqString)) out.add(py(m[1]));
      if (closesArray(line)) inArray = false;
      continue;
    }
    // PEP 621 : [project] dependencies = [...], [project.optional-dependencies] x = [...], [dependency-groups]
    const arr = /^([A-Za-z0-9_-]+)\s*=\s*\[(.*)$/.exec(line);
    const depArrayTable =
      (table === "project" && arr?.[1] === "dependencies") ||
      table === "project.optional-dependencies" ||
      table === "dependency-groups";
    if (arr && depArrayTable) {
      for (const m of arr[2].matchAll(reqString)) out.add(py(m[1]));
      inArray = !closesArray(arr[2]);
      continue;
    }
    // Poetry : [tool.poetry.dependencies], [tool.poetry.group.<g>.dependencies], [tool.poetry.dev-dependencies]
    if (/^tool\.poetry\.(?:group\.[^.]+\.)?(?:dev-)?dependencies$/.test(table)) {
      const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/.exec(line);
      if (m && m[1].toLowerCase() !== "python") out.add(py(m[1]));
    }
  }
  return [...out];
}

function jsonKeys(content: string, fields: string[]): string[] {
  try {
    const j = JSON.parse(content) as Record<string, unknown>;
    return fields.flatMap((f) => (j[f] && typeof j[f] === "object" ? Object.keys(j[f] as object) : []));
  } catch {
    return [];
  }
}

export const parsePackageJson = (c: string) =>
  jsonKeys(c, ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]).map((d) => d.toLowerCase());

export const parseComposerJson = (c: string) => jsonKeys(c, ["require", "require-dev"]).map((d) => d.toLowerCase());

export function parsePom(content: string): string[] {
  return [...content.matchAll(/<artifactId>\s*([^<\s]+)\s*<\/artifactId>/g)].map((m) => m[1].toLowerCase());
}

export function parseGradle(content: string): string[] {
  return [...content.matchAll(/["']([\w.-]+):([\w.-]+)(?::[^"']*)?["']/g)].map((m) => m[2].toLowerCase());
}

/** Dépendance -> fichier où elle a été trouvée (première occurrence). */
export function extractDependencies(files: DepFile[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of files) {
    const b = base(f.path).toLowerCase();
    let deps: string[] = [];
    if (/^requirements.*\.txt$/.test(b)) deps = parseRequirements(f.content);
    else if (b === "pyproject.toml") deps = parsePyproject(f.content);
    else if (b === "package.json") deps = parsePackageJson(f.content);
    else if (b === "composer.json") deps = parseComposerJson(f.content);
    else if (b === "pom.xml") deps = parsePom(f.content);
    else if (b === "build.gradle" || b === "build.gradle.kts") deps = parseGradle(f.content);
    for (const d of deps) if (!out.has(d)) out.set(d, f.path);
  }
  return out;
}

/** Noms de fichiers dont le contenu doit être lu (taille limitée). */
export function isDependencyFile(path: string): boolean {
  const b = base(path).toLowerCase();
  return (
    /^requirements.*\.txt$/.test(b) ||
    ["pyproject.toml", "package.json", "composer.json", "pom.xml", "build.gradle", "build.gradle.kts"].includes(b)
  );
}
