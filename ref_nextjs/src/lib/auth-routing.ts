/**
 * Routage d'authentification (pur, testé) : une seule règle pour le proxy, le callback, /login et /.
 * - /login et /auth/* ne sont JAMAIS redirigés vers /login (aucune boucle possible) ;
 * - destination unique selon le rôle : recruteur (email autorisé) -> /company/offers, sinon /student/profile ;
 * - un lien `next` vers l'espace de l'autre rôle ou vers une page d'authentification est ignoré.
 */
import { isCompanyEmail } from "./access";
import { PROTECTED_PREFIXES } from "./config";

export type AppRole = "student" | "company";
export const HOME: Record<AppRole, string> = { company: "/company/offers", student: "/student/profile" };
export const AUTH_EXEMPT = ["/login", "/auth"] as const;

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`);
export const isAuthExempt = (path: string) => AUTH_EXEMPT.some((p) => under(path, p));
export const roleOfEmail = (email: string | null | undefined): AppRole => (isCompanyEmail(email) ? "company" : "student");

/** Destination après connexion : `next` s'il est sûr et compatible avec le rôle, sinon l'accueil du rôle. */
export function resolveDestination(role: AppRole, next?: string | null): string {
  const home = HOME[role];
  if (!next || next === "/" || !next.startsWith("/") || next.startsWith("//") || isAuthExempt(next) || under(next, "/consent")) return home;
  if (role === "company" ? under(next, "/student") : under(next, "/company")) return home;
  return next;
}

export type ProxyDecision = { kind: "next" } | { kind: "redirect"; to: string };
/** Décision du proxy pour un chemin, selon la session (utilisateur Supabase ou null). */
export function proxyDecision(path: string, user: { email?: string | null } | null): ProxyDecision {
  if (isAuthExempt(path)) return { kind: "next" };
  if (!user) {
    return PROTECTED_PREFIXES.some((p) => under(path, p)) ? { kind: "redirect", to: `/login?next=${encodeURIComponent(path)}` } : { kind: "next" };
  }
  const role = roleOfEmail(user.email);
  if (role === "student" && under(path, "/company")) return { kind: "redirect", to: HOME.student };
  if (role === "company" && under(path, "/student")) return { kind: "redirect", to: HOME.company };
  return { kind: "next" };
}

/** Cookies de session Supabase (y compris découpés en .0, .1...), hors vérificateur PKCE. */
export const isSupabaseAuthCookie = (name: string) => /^sb-[a-z0-9-]+-auth-token(\.\d+)?$/i.test(name);

/** Session morte (jeton de rafraîchissement invalide ou expiré) : les cookies doivent être effacés. */
export function isStaleSessionError(err: { name?: string; status?: number; code?: string; message?: string } | null | undefined): boolean {
  if (!err || err.name === "AuthSessionMissingError") return false;
  if (["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired", "bad_jwt"].includes(err.code ?? "")) return true;
  return /refresh token|invalid jwt|jwt expired|session.*(not found|expired)/i.test(err.message ?? "");
}
