/** Messages d'authentification en français (erreurs Supabase Auth et codes renvoyés au callback). Pur. */
export function authErrorMessage(err: { message?: string; code?: string; status?: number } | string | null | undefined): string {
  const code = typeof err === "string" ? err : err?.code ?? "";
  const msg = (typeof err === "string" ? err : err?.message ?? "").toLowerCase();
  const has = (...k: string[]) => k.some((x) => code === x || msg.includes(x));
  if (has("invalid_credentials", "invalid login credentials")) return "Email ou mot de passe incorrect.";
  if (has("email_not_confirmed", "email not confirmed")) return "Email pas encore confirmé : saisis le code à 6 chiffres reçu par email.";
  if (has("user_already_exists", "already registered")) return "Compte déjà existant : connecte-toi ou utilise « Mot de passe oublié ? ».";
  if (has("same_password", "should be different")) return "Le nouveau mot de passe doit être différent de l'ancien.";
  if (has("weak_password", "password should be")) return "Mot de passe trop faible : 6 caractères minimum.";
  if (has("email_address_invalid", "invalid email", "unable to validate email")) return "Adresse email invalide.";
  if (has("over_email_send_rate_limit", "over_request_rate_limit", "rate limit", "security purposes")) return "Trop de tentatives : patiente une minute avant de réessayer.";
  if (has("otp_expired", "otp_disabled", "token has expired", "invalid token", "invalid otp", "otp")) return "Code invalide ou expiré : vérifie les 6 chiffres ou demande un nouveau code.";
  if (has("provider_disabled", "unsupported provider", "provider is not enabled")) return "Ce mode de connexion n'est pas activé pour le moment.";
  if (has("signup_disabled", "signups not allowed")) return "La création de compte est désactivée pour le moment.";
  if (has("oauth", "access_denied", "bad_oauth_state", "bad_code_verifier", "flow_state_not_found", "flow_state_expired")) return "Connexion annulée ou interrompue : réessaie.";
  if (has("session")) return "Session expirée : reconnecte-toi.";
  if (has("failed to fetch", "network")) return "Connexion au serveur impossible : vérifie ta connexion internet.";
  return "La connexion a échoué. Réessaie.";
}
