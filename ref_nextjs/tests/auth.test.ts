import { describe, expect, it } from "vitest";
import { HOME, isAuthExempt, isStaleSessionError, isSupabaseAuthCookie, proxyDecision, resolveDestination, roleOfEmail } from "@/lib/auth-routing";
import { authErrorMessage } from "@/lib/auth-errors";
import { emailIssue, isCompleteOtp, passwordIssue, sanitizeOtp, OTP_LENGTH, PASSWORD_MIN, RESEND_COOLDOWN_S } from "@/lib/auth-flow";
import { safeNextPath } from "@/lib/paths";

const RH = { email: "naji.youssef2006@gmail.com" };
const STUDENT = { email: "etudiant@exemple.ma" };

describe("rôle et destination unique", () => {
  it("seul l'email autorisé est recruteur, quel que soit le fournisseur ; casse et espaces ignorés", () => {
    expect(roleOfEmail(RH.email)).toBe("company");
    expect(roleOfEmail("  NAJI.Youssef2006@Gmail.COM ")).toBe("company");
    for (const e of ["autre@gmail.com", "naji.youssef2006@gmail.co", "", null, undefined]) expect(roleOfEmail(e)).toBe("student");
  });
  it("destination : accueil du rôle, `next` conservé seulement s'il est compatible et sûr", () => {
    expect(resolveDestination("company")).toBe("/company/offers");
    expect(resolveDestination("student", "/")).toBe("/student/profile");
    expect(resolveDestination("student", "/student/offers?tab=role")).toBe("/student/offers?tab=role");
    expect(resolveDestination("student", "/company/offers")).toBe(HOME.student);
    expect(resolveDestination("company", "/student/profile")).toBe(HOME.company);
    for (const bad of ["/login", "/login?next=/x", "/auth/callback", "/consent", "//evil.com", "https://evil.com"]) {
      expect(resolveDestination("student", bad)).toBe(HOME.student);
    }
  });
});

describe("anti-boucle du proxy", () => {
  const paths = ["/login", "/login?error=session", "/auth/callback", "/auth/callback?code=x", "/auth/signout"];
  it("/login et /auth/* ne sont jamais redirigés, avec ou sans session, quel que soit le rôle", () => {
    for (const p of paths) for (const u of [null, RH, STUDENT]) expect(proxyDecision(p, u)).toEqual({ kind: "next" });
    expect(paths.every(isAuthExempt)).toBe(true);
    expect(isAuthExempt("/loginx")).toBe(false);
  });
  it("sans session : pages protégées -> /login?next= ; pages publiques libres", () => {
    expect(proxyDecision("/student/profile", null)).toEqual({ kind: "redirect", to: "/login?next=%2Fstudent%2Fprofile" });
    expect(proxyDecision("/company/offers", null)).toMatchObject({ kind: "redirect" });
    for (const p of ["/", "/offres", "/offres/data-1", "/status"]) expect(proxyDecision(p, null)).toEqual({ kind: "next" });
  });
  it("séparation stricte des espaces, sans aller-retour possible", () => {
    expect(proxyDecision("/company/offers/new", STUDENT)).toEqual({ kind: "redirect", to: "/student/profile" });
    expect(proxyDecision("/student/profile", RH)).toEqual({ kind: "redirect", to: "/company/offers" });
    expect(proxyDecision("/company/offers", RH)).toEqual({ kind: "next" });
    expect(proxyDecision("/student/simulator", STUDENT)).toEqual({ kind: "next" });
    // Toute cible de redirection est elle-même acceptée pour ce rôle : jamais de seconde redirection.
    for (const u of [null, RH, STUDENT]) for (const p of ["/student/profile", "/company/offers", "/consent", "/settings/privacy"]) {
      const d = proxyDecision(p, u);
      if (d.kind === "redirect") expect(proxyDecision(d.to.split("?")[0], u)).toEqual({ kind: "next" });
    }
  });
  it("après connexion, la destination n'est jamais redirigée par le proxy", () => {
    for (const [u, role] of [[RH, "company"], [STUDENT, "student"]] as const) {
      for (const next of ["/", "/student/offers", "/company/offers/1", "/login"]) {
        expect(proxyDecision(resolveDestination(role, safeNextPath(next)), u)).toEqual({ kind: "next" });
      }
    }
  });
  it("session morte : cookies Supabase effacés (pas le vérificateur PKCE) ; session absente : rien à effacer", () => {
    expect(isSupabaseAuthCookie("sb-erbrfkrydnghcgmyuwzw-auth-token")).toBe(true);
    expect(isSupabaseAuthCookie("sb-erbrfkrydnghcgmyuwzw-auth-token.1")).toBe(true);
    expect(isSupabaseAuthCookie("sb-erbrfkrydnghcgmyuwzw-auth-token-code-verifier")).toBe(false);
    expect(isSupabaseAuthCookie("theme")).toBe(false);
    expect(isStaleSessionError({ code: "refresh_token_not_found" })).toBe(true);
    expect(isStaleSessionError({ message: "Invalid Refresh Token: Refresh Token Not Found" })).toBe(true);
    expect(isStaleSessionError({ name: "AuthSessionMissingError", message: "Auth session missing!" })).toBe(false);
    expect(isStaleSessionError({ message: "fetch failed" })).toBe(false); // panne réseau : on ne déconnecte pas
    expect(isStaleSessionError(null)).toBe(false);
  });
});

describe("formulaire et code à 6 chiffres", () => {
  it("règles : email, mot de passe 6 caractères, renvoi après 30 s", () => {
    expect([PASSWORD_MIN, OTP_LENGTH, RESEND_COOLDOWN_S]).toEqual([6, 6, 30]);
    expect(emailIssue(" Prenom.Nom@Exemple.ma ")).toBeNull();
    expect(emailIssue("pas-un-email")).toBe("Adresse email invalide.");
    expect(passwordIssue("12345")).toMatch(/6 caractères minimum/);
    expect(passwordIssue("123456")).toBeNull();
  });
  it("code : chiffres seulement, collage tolérant, longueur exacte", () => {
    expect(sanitizeOtp("12 34-56")).toBe("123456");
    expect(sanitizeOtp("1234567890")).toBe("123456");
    expect(sanitizeOtp("abc")).toBe("");
    expect(isCompleteOtp("123456")).toBe(true);
    expect(isCompleteOtp("12345")).toBe(false);
    expect(isCompleteOtp("12a456")).toBe(false);
  });
  it("erreurs Supabase traduites en messages humains", () => {
    expect(authErrorMessage({ code: "invalid_credentials" })).toBe("Email ou mot de passe incorrect.");
    expect(authErrorMessage({ code: "user_already_exists" })).toMatch(/^Compte déjà existant/);
    expect(authErrorMessage({ code: "otp_expired", message: "Token has expired or is invalid" })).toMatch(/^Code invalide ou expiré/);
    expect(authErrorMessage({ message: "Token has expired or is invalid" })).toMatch(/^Code invalide ou expiré/);
    expect(authErrorMessage({ code: "email_not_confirmed" })).toMatch(/code à 6 chiffres/);
    expect(authErrorMessage({ code: "same_password" })).toMatch(/différent/);
    expect(authErrorMessage({ code: "weak_password" })).toMatch(/6 caractères/);
    expect(authErrorMessage("bad_code_verifier")).toMatch(/interrompue/);
    expect(authErrorMessage("session")).toMatch(/Session expirée/);
    expect(authErrorMessage({ message: "Failed to fetch" })).toMatch(/internet/);
  });
});
