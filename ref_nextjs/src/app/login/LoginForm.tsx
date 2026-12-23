"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { GITHUB_OAUTH_SCOPES } from "@/lib/config";
import { authErrorMessage } from "@/lib/auth-errors";
import { OTP_LENGTH, PASSWORD_MIN, RESEND_COOLDOWN_S, emailIssue, isCompleteOtp, normalizeEmail, passwordIssue, sanitizeOtp } from "@/lib/auth-flow";

/** signin / signup : onglets ; verify : code d'inscription ; forgot : email de récupération ; reset : code + nouveau mot de passe. */
type View = "signin" | "signup" | "verify" | "forgot" | "reset";
type Busy = null | "submit" | "google" | "github" | "resend";
type Notice = { kind: "error" | "success"; text: string } | null;

function Spinner() {
  return (
    <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="4" />
      <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}
const GoogleIcon = () => (
  <svg className="h-4 w-4" viewBox="0 0 48 48" aria-hidden>
    <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
    <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
    <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
    <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
  </svg>
);
const GitHubIcon = () => (
  <svg className="h-4 w-4" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
  </svg>
);

function PasswordField({ id, label, value, onChange, autoComplete, hint }: {
  id: string; label: string; value: string; onChange: (v: string) => void; autoComplete: string; hint?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="label">{label}</label>
      <div className="relative">
        <input id={id} type={show ? "text" : "password"} required minLength={PASSWORD_MIN} autoComplete={autoComplete} value={value}
          onChange={(e) => onChange(e.target.value)} className="input pr-20" />
        <button type="button" onClick={() => setShow((v) => !v)} aria-pressed={show} aria-controls={id}
          className="absolute inset-y-0 right-0 px-3 text-xs font-medium text-slate-500 hover:text-slate-900 focus-visible:text-slate-900">
          {show ? "Masquer" : "Afficher"}
        </button>
      </div>
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

/** Code à 6 chiffres : une case par chiffre, collage du code complet, retour arrière vers la case précédente. */
function OtpInput({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const focus = (i: number) => refs.current[Math.max(0, Math.min(i, OTP_LENGTH - 1))]?.focus();
  useEffect(() => focus(value.length), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex justify-center gap-2" role="group" aria-label="Code à 6 chiffres">
      {Array.from({ length: OTP_LENGTH }, (_, i) => (
        <input key={i} ref={(el) => { refs.current[i] = el; }} value={value[i] ?? ""} disabled={disabled}
          inputMode="numeric" autoComplete={i === 0 ? "one-time-code" : "off"} aria-label={`Chiffre ${i + 1}`}
          className="h-12 w-11 rounded-lg border border-slate-300 bg-white text-center text-lg font-semibold tabular-nums text-slate-900 outline-none transition focus:border-brand-600 focus:ring-2 focus:ring-brand-500/30 disabled:opacity-60"
          onChange={(e) => {
            const d = sanitizeOtp(e.target.value).slice(-1);
            if (!d) return;
            const next = sanitizeOtp(value.slice(0, i) + d + value.slice(i + 1));
            onChange(next);
            focus(i + 1);
          }}
          onPaste={(e) => {
            e.preventDefault();
            const next = sanitizeOtp(e.clipboardData.getData("text"));
            onChange(next);
            focus(next.length);
          }}
          onKeyDown={(e) => {
            if (e.key === "Backspace") {
              e.preventDefault();
              const at = value[i] ? i : i - 1;
              if (at < 0) return;
              onChange(value.slice(0, at) + value.slice(at + 1));
              focus(at);
            } else if (e.key === "ArrowLeft") focus(i - 1);
            else if (e.key === "ArrowRight") focus(i + 1);
          }} />
      ))}
    </div>
  );
}

export function LoginForm({ next, initialError }: { next: string; initialError?: string | null }) {
  const [view, setView] = useState<View>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [codeVerified, setCodeVerified] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<Notice>(initialError ? { kind: "error", text: initialError } : null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const supabase = () => createClient();
  const callback = () => `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`;
  /** Une seule destination : le callback crée le profil et redirige selon le rôle. */
  const finish = () => window.location.assign(`/auth/callback?next=${encodeURIComponent(next)}`);
  const go = (v: View) => { setView(v); setNotice(null); setCode(""); setCodeVerified(false); setNewPassword(""); };

  /** Exécute une action ; `true` = navigation en cours (le bouton reste désactivé, pas de double envoi). */
  async function run(kind: Exclude<Busy, null>, action: () => Promise<boolean | void>) {
    if (busy) return;
    setBusy(kind);
    setNotice(null);
    let navigating = false;
    try {
      navigating = (await action()) === true;
    } catch (e) {
      setNotice({ kind: "error", text: authErrorMessage(e as { message?: string; code?: string }) });
    } finally {
      if (!navigating) setBusy(null);
    }
  }
  const check = (...issues: (string | null)[]) => {
    const issue = issues.find(Boolean);
    if (issue) throw { message: "", code: "", text: issue };
  };
  const guarded = (kind: Exclude<Busy, null>, action: () => Promise<boolean | void>) => run(kind, async () => {
    try {
      return await action();
    } catch (e) {
      if ((e as { text?: string }).text) { setNotice({ kind: "error", text: (e as { text: string }).text }); return; }
      throw e;
    }
  });

  const sendSignupCode = async () => {
    const { error } = await supabase().auth.resend({ type: "signup", email: normalizeEmail(email), options: { emailRedirectTo: callback() } });
    if (error) throw error;
  };
  const sendRecoveryCode = async () => {
    const { error } = await supabase().auth.resetPasswordForEmail(normalizeEmail(email), { redirectTo: callback() });
    if (error) throw error;
  };
  const codeSent = (text: string) => { setCooldown(RESEND_COOLDOWN_S); setNotice({ kind: "success", text }); };

  const signIn = () => guarded("submit", async () => {
    check(emailIssue(email), password ? null : "Saisis ton mot de passe.");
    const { error } = await supabase().auth.signInWithPassword({ email: normalizeEmail(email), password });
    if (error?.code === "email_not_confirmed" || /not confirmed/i.test(error?.message ?? "")) {
      await sendSignupCode().catch(() => undefined);
      setView("verify"); setCode("");
      codeSent(`Ton email n'est pas encore confirmé : un code à 6 chiffres vient d'être envoyé à ${normalizeEmail(email)}.`);
      return;
    }
    if (error) throw error;
    finish();
    return true;
  });

  const signUp = () => guarded("submit", async () => {
    check(emailIssue(email), passwordIssue(password));
    const { data, error } = await supabase().auth.signUp({ email: normalizeEmail(email), password, options: { emailRedirectTo: callback() } });
    if (error) throw error;
    // Supabase masque les comptes existants : aucune identité => email déjà inscrit.
    if (data.user && !data.user.identities?.length) throw { code: "user_already_exists" };
    if (data.session) { finish(); return true; } // confirmation email désactivée : connecté directement
    setView("verify"); setCode("");
    codeSent(`Code à 6 chiffres envoyé à ${normalizeEmail(email)}.`);
  });

  const verifySignup = () => guarded("submit", async () => {
    check(isCompleteOtp(code) ? null : "Saisis les 6 chiffres du code.");
    const auth = supabase().auth;
    let { error } = await auth.verifyOtp({ email: normalizeEmail(email), token: code, type: "signup" });
    if (error) ({ error } = await auth.verifyOtp({ email: normalizeEmail(email), token: code, type: "email" }));
    if (error) throw error;
    finish();
    return true;
  });

  const startRecovery = () => guarded("submit", async () => {
    check(emailIssue(email));
    await sendRecoveryCode();
    setView("reset"); setCode(""); setCodeVerified(false);
    codeSent(`Si un compte existe pour ${normalizeEmail(email)}, un code à 6 chiffres vient d'être envoyé.`);
  });

  const verifyRecovery = () => guarded("submit", async () => {
    check(isCompleteOtp(code) ? null : "Saisis les 6 chiffres du code.");
    const { error } = await supabase().auth.verifyOtp({ email: normalizeEmail(email), token: code, type: "recovery" });
    if (error) throw error;
    setCodeVerified(true);
    setNotice({ kind: "success", text: "Code validé. Choisis ton nouveau mot de passe." });
  });

  const savePassword = () => guarded("submit", async () => {
    check(passwordIssue(newPassword));
    const { error } = await supabase().auth.updateUser({ password: newPassword });
    if (error) throw error;
    finish();
    return true;
  });

  const resend = () => guarded("resend", async () => {
    if (cooldown > 0) return;
    await (view === "verify" ? sendSignupCode() : sendRecoveryCode());
    codeSent(`Nouveau code envoyé à ${normalizeEmail(email)}.`);
  });

  const oauth = (provider: "google" | "github") => run(provider, async () => {
    const { error } = await supabase().auth.signInWithOAuth({
      provider,
      options: { redirectTo: callback(), ...(provider === "github" ? { scopes: GITHUB_OAUTH_SCOPES } : {}) },
    });
    if (error) throw error;
    return true; // le navigateur part chez le fournisseur
  });

  const disabled = busy !== null;
  const primary = (label: string, loading: string) => (
    <button type="submit" disabled={disabled} className="btn btn-primary flex w-full items-center justify-center gap-2 py-2.5">
      {busy === "submit" ? <><Spinner /> {loading}</> : label}
    </button>
  );
  const submit = (f: () => void) => (e: React.FormEvent) => { e.preventDefault(); f(); };
  const codeScreen = view === "verify" || view === "reset";

  return (
    <div className="card space-y-5 p-6 sm:p-8" data-testid="login-card">
      <div className="space-y-2 text-center">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-lg font-bold text-white">P</div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">PFE-MATCH</h1>
        <p className="text-sm text-slate-500">
          {view === "signup" ? "Crée ton compte en quelques secondes."
            : view === "verify" ? "Confirme ton adresse email."
              : view === "forgot" || view === "reset" ? "Récupération du mot de passe."
                : "Connecte-toi : ton espace s'ouvre automatiquement."}
        </p>
      </div>

      {(view === "signin" || view === "signup") && (
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="Connexion ou inscription">
          {([["signin", "Se connecter"], ["signup", "Créer un compte"]] as const).map(([v, label]) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => go(v)} disabled={disabled}
              className={`rounded-lg py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${view === v ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-900"}`}>
              {label}
            </button>
          ))}
        </div>
      )}

      {notice && (
        <p role={notice.kind === "error" ? "alert" : "status"} className={`alert ${notice.kind === "error" ? "alert-error" : "alert-success"} text-sm`} data-testid="login-notice">
          {notice.text}
        </p>
      )}

      {view === "signin" && (
        <form onSubmit={submit(signIn)} className="space-y-4" noValidate>
          <div className="space-y-1">
            <label htmlFor="email" className="label">Email</label>
            <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="input" placeholder="prenom.nom@exemple.ma" />
          </div>
          <PasswordField id="password" label="Mot de passe" value={password} onChange={setPassword} autoComplete="current-password" />
          <div className="-mt-2 text-right">
            <button type="button" className="text-xs font-medium text-brand-600 hover:underline" onClick={() => go("forgot")}>Mot de passe oublié ?</button>
          </div>
          {primary("Se connecter", "Connexion...")}
        </form>
      )}

      {view === "signup" && (
        <form onSubmit={submit(signUp)} className="space-y-4" noValidate>
          <div className="space-y-1">
            <label htmlFor="email" className="label">Email</label>
            <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="input" placeholder="prenom.nom@exemple.ma" />
          </div>
          <PasswordField id="password" label="Mot de passe" value={password} onChange={setPassword} autoComplete="new-password" hint={`${PASSWORD_MIN} caractères minimum.`} />
          {primary("Créer mon compte", "Création...")}
        </form>
      )}

      {view === "forgot" && (
        <form onSubmit={submit(startRecovery)} className="space-y-4" noValidate>
          <div className="space-y-1">
            <label htmlFor="email" className="label">Email du compte</label>
            <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="input" />
          </div>
          {primary("Recevoir un code", "Envoi...")}
          <button type="button" className="w-full text-center text-sm text-slate-500 hover:text-slate-900" onClick={() => go("signin")}>← Retour à la connexion</button>
        </form>
      )}

      {codeScreen && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
            <span className="min-w-0 truncate">Code envoyé à <strong className="text-slate-900">{normalizeEmail(email)}</strong></span>
            <button type="button" className="shrink-0 text-xs font-medium text-brand-600 hover:underline" disabled={disabled}
              onClick={() => go(view === "verify" ? "signup" : "forgot")}>Modifier l&apos;e-mail</button>
          </div>
          {!(view === "reset" && codeVerified) ? (
            <form onSubmit={submit(view === "verify" ? verifySignup : verifyRecovery)} className="space-y-4">
              <OtpInput value={code} onChange={setCode} disabled={disabled} />
              {primary("Valider le code", "Vérification...")}
              <button type="button" onClick={resend} disabled={disabled || cooldown > 0}
                className="flex w-full items-center justify-center gap-2 text-sm text-slate-600 hover:text-slate-900 disabled:text-slate-400">
                {busy === "resend" ? <><Spinner /> Envoi...</> : cooldown > 0 ? `Renvoyer le code (${cooldown} s)` : "Renvoyer le code"}
              </button>
            </form>
          ) : (
            <form onSubmit={submit(savePassword)} className="space-y-4" noValidate>
              <PasswordField id="new-password" label="Nouveau mot de passe" value={newPassword} onChange={setNewPassword} autoComplete="new-password" hint={`${PASSWORD_MIN} caractères minimum.`} />
              {primary("Enregistrer et me connecter", "Enregistrement...")}
            </form>
          )}
        </div>
      )}

      {(view === "signin" || view === "signup") && (
        <>
          <div className="flex items-center gap-3 text-xs text-slate-400" aria-hidden>
            <span className="h-px flex-1 bg-slate-200" />ou continuer avec<span className="h-px flex-1 bg-slate-200" />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {([["google", "Google", <GoogleIcon key="g" />], ["github", "GitHub", <GitHubIcon key="h" />]] as const).map(([p, label, icon]) => (
              <button key={p} type="button" onClick={() => oauth(p)} disabled={disabled}
                className="btn btn-secondary flex w-full items-center justify-center gap-2 py-2.5">
                {busy === p ? <Spinner /> : icon} Continuer avec {label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
