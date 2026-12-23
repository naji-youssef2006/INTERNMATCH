/** Règles du formulaire de connexion et du code à 6 chiffres (pur, testé, importable côté client). */
export const PASSWORD_MIN = 6;
export const OTP_LENGTH = 6;
export const RESEND_COOLDOWN_S = 30;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const normalizeEmail = (v: string) => v.trim().toLowerCase();
export const emailIssue = (v: string) => (EMAIL_RE.test(normalizeEmail(v)) ? null : "Adresse email invalide.");
export const passwordIssue = (v: string) => (v.length >= PASSWORD_MIN ? null : `Mot de passe trop court : ${PASSWORD_MIN} caractères minimum.`);
/** Chiffres uniquement, 6 au maximum (saisie, collage « 123 456 », etc.). */
export const sanitizeOtp = (v: string) => v.replace(/\D/g, "").slice(0, OTP_LENGTH);
export const isCompleteOtp = (v: string) => new RegExp(`^\\d{${OTP_LENGTH}}$`).test(v);
