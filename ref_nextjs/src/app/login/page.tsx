import { redirect } from "next/navigation";
import { LoginForm } from "./LoginForm";
import { safeNextPath } from "@/lib/paths";
import { authErrorMessage } from "@/lib/auth-errors";
import { getSessionProfile } from "@/lib/auth";
import { resolveDestination } from "@/lib/auth-routing";

export const dynamic = "force-dynamic";

/**
 * Déjà connecté : redirection directe vers son espace (une seule étape). Sans session valide, la page
 * s'affiche toujours (jamais de redirection vers /login depuis /login : aucune boucle possible).
 */
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const sp = await searchParams;
  const next = safeNextPath(sp.next);
  const profile = sp.error ? null : await getSessionProfile().catch(() => null);
  if (profile) {
    const target = resolveDestination(profile.role, next);
    redirect(profile.hasConsented ? target : `/consent?next=${encodeURIComponent(target)}`);
  }
  return (
    <div className="mx-auto w-full max-w-md pt-2 sm:pt-6">
      <LoginForm next={next} initialError={sp.error ? authErrorMessage(sp.error) : null} />
    </div>
  );
}
