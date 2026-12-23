import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { getSessionProfile } from "@/lib/auth";
import { safeNextPath } from "@/lib/paths";
import { resolveDestination } from "@/lib/auth-routing";
import { publicOrigin } from "@/lib/public-origin";

/**
 * Point d'arrivée unique après authentification (OAuth Google/GitHub, lien email, mot de passe, code OTP).
 * Le profil est créé ou resynchronisé (getSessionProfile), puis une seule redirection vers l'espace du rôle.
 * Les erreurs renvoient vers /login avec un code lisible (jamais de boucle : /login ne redirige pas sans session).
 * Le jeton OAuth du fournisseur n'est jamais stocké.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const origin = publicOrigin(request);
  const next = safeNextPath(searchParams.get("next"));
  const fail = (code: string) => NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(code)}`);

  const providerError = searchParams.get("error_code") ?? searchParams.get("error");
  if (providerError) return fail(providerError === "access_denied" ? "oauth" : providerError);

  const supabase = await createClient();
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return fail(error.code ?? "oauth");
  } else if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    if (error) return fail(error.code ?? "otp");
  }

  const profile = await getSessionProfile();
  if (!profile) return fail("session");
  const target = resolveDestination(profile.role, next);
  return NextResponse.redirect(`${origin}${profile.hasConsented ? target : `/consent?next=${encodeURIComponent(target)}`}`);
}
