/**
 * Emails aux candidats (phase 11). Envoi via Resend si RESEND_API_KEY et EMAIL_FROM sont configurés,
 * sinon simple enregistrement dans email_outbox (aperçu dans l'interface). Aucun autre fournisseur n'est appelé.
 */
export type EmailMessage = { to: string; subject: string; text: string };
/** Nom d'expéditeur affiché (marque). */
export const SENDER_NAME = "PFE-MATCH";
/**
 * Expéditeur « PFE-MATCH <adresse> » à partir de EMAIL_FROM (adresse seule ou déjà formatée) ; null si non configuré.
 * Sans fournisseur configuré, les emails restent dans la boîte d'envoi (outbox) : aucun SMTP tiers requis.
 */
export function senderAddress(env: Record<string, string | undefined> = process.env): string | null {
  const from = env.EMAIL_FROM?.trim();
  if (!from) return null;
  return from.includes("<") ? from : `${env.EMAIL_FROM_NAME?.trim() || SENDER_NAME} <${from}>`;
}
export type SendResult = { status: "sent" | "failed" | "logged"; provider: "resend" | "outbox"; error?: string };

export const DEFAULT_SUBJECT = "Votre candidature « {{offre}} » est retenue";
export const DEFAULT_BODY = `Bonjour {{prenom}},

Nous avons le plaisir de vous informer que votre candidature au PFE « {{offre}} » chez {{entreprise}} est retenue.

Nous reviendrons vers vous très prochainement pour la suite du processus.

Cordialement,
L'équipe recrutement de {{entreprise}}`;

export const TEMPLATE_VARS = ["prenom", "nom", "offre", "entreprise", "score", "rang"] as const;

/** Remplace {{variable}} ; variable inconnue => vide. Le sujet ne peut contenir de retour à la ligne (en-têtes). */
export function renderTemplate(tpl: string, vars: Partial<Record<(typeof TEMPLATE_VARS)[number], string>>): string {
  return tpl.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_, k: string) => (vars as Record<string, string | undefined>)[k.toLowerCase()] ?? "");
}
export const renderSubject = (tpl: string, vars: Parameters<typeof renderTemplate>[1]) =>
  renderTemplate(tpl, vars).replace(/[\r\n]+/g, " ").trim().slice(0, 200);

export const firstName = (full: string) => full.trim().split(/\s+/)[0] ?? full;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (v: string) => EMAIL_RE.test(v);

export async function sendEmail(
  msg: EmailMessage, env: Record<string, string | undefined> = process.env, fetcher: typeof fetch = fetch,
): Promise<SendResult> {
  if (!isEmail(msg.to)) return { status: "failed", provider: "outbox", error: "adresse invalide" };
  const key = env.RESEND_API_KEY;
  const from = senderAddress(env);
  if (!key || !from) return { status: "logged", provider: "outbox" };
  try {
    const res = await fetcher("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [msg.to], subject: msg.subject, text: msg.text }),
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok ? { status: "sent", provider: "resend" } : { status: "failed", provider: "resend", error: `HTTP ${res.status}` };
  } catch (e) {
    return { status: "failed", provider: "resend", error: (e as Error).message.slice(0, 200) };
  }
}
