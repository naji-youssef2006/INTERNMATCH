import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { publicOrigin } from "@/lib/public-origin";
import { isAuthExempt, isStaleSessionError, isSupabaseAuthCookie, proxyDecision } from "@/lib/auth-routing";

/**
 * Rafraîchit la session Supabase et applique la séparation des espaces.
 * Anti-boucle : /login et /auth/* passent sans aucun contrôle (le callback a besoin de ses cookies PKCE intacts).
 * Session morte : les cookies Supabase sont effacés au lieu de renvoyer en boucle vers /login.
 */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (isAuthExempt(path)) return NextResponse.next({ request });
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return response;
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  const { data: { user }, error } = await supabase.auth.getUser();
  if (!user && isStaleSessionError(error)) {
    for (const c of request.cookies.getAll()) if (isSupabaseAuthCookie(c.name)) response.cookies.delete(c.name);
  }
  const decision = proxyDecision(path, user);
  if (decision.kind === "next") return response;
  const redirect = NextResponse.redirect(new URL(decision.to, publicOrigin(request)));
  // Conserve les cookies rafraîchis ou effacés ci-dessus.
  for (const c of response.cookies.getAll()) redirect.cookies.set(c);
  return redirect;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|txt|xml|woff2?)$).*)"],
};
