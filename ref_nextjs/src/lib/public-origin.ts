/**
 * Origine publique de l'application, utilisable derrière un proxy (SnapDeploy, Cloudflare...).
 * Derrière un proxy, `request.url` et `nextUrl.origin` valent l'adresse d'écoute interne (http://localhost:PORT) :
 * toute redirection construite dessus renvoie le navigateur vers localhost (ERR_CONNECTION_REFUSED).
 * Ordre : APP_BASE_URL, puis x-forwarded-proto + x-forwarded-host (ou host), puis l'origine de la requête (dev local seulement).
 * Pur et sans dépendance Node : utilisable dans proxy.ts.
 */
type HeaderSource = { get(name: string): string | null };
const first = (v: string | null) => v?.split(",")[0]?.trim() || null;
const isLocal = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?$/i.test(host);

export function publicOrigin(request: { headers: HeaderSource; url: string }, env: Record<string, string | undefined> = process.env): string {
  const configured = env.APP_BASE_URL?.trim().replace(/\/+$/, "");
  const prod = env.NODE_ENV === "production";
  if (configured && !(prod && /localhost|127\.0\.0\.1/i.test(configured))) return configured;
  const host = first(request.headers.get("x-forwarded-host")) ?? first(request.headers.get("host"));
  if (host && !(prod && isLocal(host))) {
    const proto = first(request.headers.get("x-forwarded-proto")) ?? (isLocal(host) ? "http" : "https");
    return `${proto}://${host}`;
  }
  return new URL(request.url).origin;
}
