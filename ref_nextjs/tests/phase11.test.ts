import { senderAddress } from "@/lib/email";
import { authErrorMessage } from "@/lib/auth-errors";
import { companyEmails, isCompanyEmail } from "@/lib/access";
import { describe, expect, it } from "vitest";
import { isOfferOpen, isoToLocalInput, localInputToIso, timeLeft } from "@/lib/offers/time";
import { DEFAULT_BODY, firstName, renderSubject, renderTemplate, sendEmail } from "@/lib/email";
import { defaultCompanyName, roleForUser, selectTopN } from "@/lib/company/ensure";
import { monogram } from "@/components/CompanyLogo";
import { demoLoginEnabled } from "@/lib/demo";
import { jobPostingJsonLd } from "@/lib/jobposting";

const NOW = new Date("2026-12-01T12:00:00Z");

describe("date limite et compte à rebours", () => {
  it("libellés : jours, heures, minutes, clos", () => {
    expect(timeLeft("2026-12-11T12:00:00Z", NOW)).toMatchObject({ expired: false, urgent: false, label: "Il reste 10 jours" });
    expect(timeLeft("2026-12-04T15:00:00Z", NOW)?.label).toBe("Il reste 3 jours et 3 h");
    expect(timeLeft("2026-12-01T17:30:00Z", NOW)).toMatchObject({ urgent: true, label: "Il reste 5 h 30 min" });
    expect(timeLeft("2026-12-01T12:20:00Z", NOW)?.label).toBe("Il reste 20 minutes");
    expect(timeLeft("2026-11-30T12:00:00Z", NOW)).toMatchObject({ expired: true, label: "Candidatures closes" });
    expect(timeLeft(null, NOW)).toBeNull();
  });
  it("offre ouverte = publiée et non expirée", () => {
    expect(isOfferOpen({ status: "published", deadline_at: null }, NOW)).toBe(true);
    expect(isOfferOpen({ status: "published", deadline_at: "2026-12-02T00:00:00Z" }, NOW)).toBe(true);
    expect(isOfferOpen({ status: "published", deadline_at: "2026-11-01T00:00:00Z" }, NOW)).toBe(false);
    expect(isOfferOpen({ status: "closed", deadline_at: null }, NOW)).toBe(false);
  });
  it("conversion champ date-heure <-> ISO", () => {
    const iso = localInputToIso("2027-01-15T18:30")!;
    expect(isoToLocalInput(iso)).toBe("2027-01-15T18:30");
    expect(localInputToIso("")).toBeNull();
    expect(localInputToIso("n'importe quoi")).toBeNull();
  });
  it("Google for Jobs : validThrough = date limite", () => {
    const ld = jobPostingJsonLd({ slug: "x", title: "T", description: null, city: null, duration_months: null, start_date: null, published_at: null, positions: null, company: "C", deadline_at: "2027-01-01T00:00:00.000Z" }, "https://a.ma");
    expect(ld.validThrough).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("email personnalisé", () => {
  const vars = { prenom: "Salma", nom: "Salma Bennani", offre: "Data Engineer", entreprise: "OCP", score: "82.5", rang: "1" };
  it("variables remplacées, variable inconnue vidée", () => {
    expect(renderTemplate("Bonjour {{prenom}} ({{ rang }}) {{inconnue}}!", vars)).toBe("Bonjour Salma (1) !");
    expect(renderTemplate(DEFAULT_BODY, vars)).toContain("« Data Engineer » chez OCP");
    expect(firstName("Salma Bennani")).toBe("Salma");
  });
  it("objet : pas de retour à la ligne (injection d'en-têtes)", () => {
    expect(renderSubject("Retenu\r\nBcc: x@y.z {{offre}}", vars)).toBe("Retenu Bcc: x@y.z Data Engineer");
  });
  it("sans fournisseur : enregistré dans le journal, aucun appel réseau", async () => {
    let called = false;
    const r = await sendEmail({ to: "a@b.ma", subject: "s", text: "t" }, {}, (async () => { called = true; return new Response(); }) as typeof fetch);
    expect(r).toEqual({ status: "logged", provider: "outbox" });
    expect(called).toBe(false);
  });
  it("Resend configuré : envoyé, ou échec explicite ; adresse invalide refusée", async () => {
    const env = { RESEND_API_KEY: "k", EMAIL_FROM: "rh@ocp.ma" };
    let body = "";
    const ok = (async (_u: RequestInfo | URL, init?: RequestInit) => { body = String(init?.body); return new Response("{}", { status: 200 }); }) as typeof fetch;
    expect(await sendEmail({ to: "a@b.ma", subject: "s", text: "t" }, env, ok)).toEqual({ status: "sent", provider: "resend" });
    expect(JSON.parse(body)).toMatchObject({ from: "PFE-MATCH <rh@ocp.ma>", to: ["a@b.ma"], subject: "s", text: "t" });
    const ko = (async () => new Response("", { status: 422 })) as typeof fetch;
    expect(await sendEmail({ to: "a@b.ma", subject: "s", text: "t" }, env, ko)).toMatchObject({ status: "failed", error: "HTTP 422" });
    expect((await sendEmail({ to: "pas-un-email", subject: "s", text: "t" }, env, ok)).status).toBe("failed");
  });
});

describe("sélection libre et comptes", () => {
  it("N premiers du classement, hors refusés", () => {
    const rows = [
      { rank: 3, status: "submitted", applicationId: "c" }, { rank: 1, status: "submitted", applicationId: "a" },
      { rank: 2, status: "rejected", applicationId: "b" }, { rank: 4, status: "shortlisted", applicationId: "d" },
    ];
    expect(selectTopN(rows, 2).map((r) => r.applicationId)).toEqual(["a", "c"]);
    expect(selectTopN(rows, 10)).toHaveLength(3);
    expect(selectTopN(rows, 0)).toEqual([]);
  });
  it("rôle déduit côté serveur : entreprise réservée à l'email autorisé, candidat pour tous les autres", () => {
    expect(roleForUser({ email: "naji.youssef2006@gmail.com" })).toBe("company");
    expect(roleForUser({ email: "  Naji.Youssef2006@Gmail.com " })).toBe("company");
    expect(roleForUser({ email: "rh@capgemini.com" })).toBe("student");
    expect(roleForUser({ email: undefined })).toBe("student");
    expect(companyEmails({})).toEqual(["naji.youssef2006@gmail.com"]);
    expect(isCompanyEmail("rh@x.ma", { COMPANY_EMAILS: "RH@x.ma, other@y.ma" })).toBe(true);
    expect(isCompanyEmail("naji.youssef2006@gmail.com", { COMPANY_EMAILS: "rh@x.ma" })).toBe(false);
    expect(isCompanyEmail("", {})).toBe(false);
    expect(defaultCompanyName("rh@capgemini.com")).toBe("Capgemini");
    expect(defaultCompanyName("ali@gmail.com", "Ali B")).toBe("Entreprise de Ali B");
  });
  it("monogramme déterministe", () => {
    expect(monogram("Attijariwafa Bank").initials).toBe("AB");
    expect(monogram("OCP")).toEqual(monogram("OCP"));
  });
  it("connexion démo : mot de passe requis, désactivée en production sauf activation explicite", () => {
    expect(demoLoginEnabled({})).toBe(false);
    expect(demoLoginEnabled({ DEMO_PASSWORD: "x", NODE_ENV: "development" })).toBe(true);
    expect(demoLoginEnabled({ DEMO_PASSWORD: "x", NODE_ENV: "production" })).toBe(false);
    expect(demoLoginEnabled({ DEMO_PASSWORD: "x", NODE_ENV: "production", DEMO_LOGIN_ENABLED: "true" })).toBe(true);
  });
});
describe("messages d'authentification en français", () => {
  it("identifiants invalides, email non confirmé, compte existant, limite, lien expiré, fournisseur désactivé", () => {
    expect(authErrorMessage({ code: "invalid_credentials", message: "Invalid login credentials" })).toBe("Email ou mot de passe incorrect.");
    expect(authErrorMessage({ message: "Email not confirmed" })).toMatch(/pas encore confirmé/);
    expect(authErrorMessage({ code: "user_already_exists" })).toMatch(/Compte déjà existant/);
    expect(authErrorMessage({ code: "over_email_send_rate_limit" })).toMatch(/Trop de tentatives/);
    expect(authErrorMessage("otp_expired")).toMatch(/expiré/);
    expect(authErrorMessage({ message: "Unsupported provider: provider is not enabled" })).toMatch(/pas activé/);
    expect(authErrorMessage("oauth")).toMatch(/annulée ou interrompue/);
    expect(authErrorMessage(null)).toBe("La connexion a échoué. Réessaie.");
  });
});
describe("expéditeur PFE-MATCH (sans SMTP obligatoire)", () => {
  it("nom de marque ajouté à l'adresse ; non configuré => boîte d'envoi locale", () => {
    expect(senderAddress({ EMAIL_FROM: "noreply@pfe-match.ma" })).toBe("PFE-MATCH <noreply@pfe-match.ma>");
    expect(senderAddress({ EMAIL_FROM: "Equipe <a@b.ma>" })).toBe("Equipe <a@b.ma>");
    expect(senderAddress({})).toBeNull();
  });
});
