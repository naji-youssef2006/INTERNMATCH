import type { Metadata } from "next";
import Link from "next/link";
import { Inter } from "next/font/google";
import "./globals.css";
import { isVerificationEnabled } from "@/lib/env";
import { getSessionProfile } from "@/lib/auth";
import { AssistantLauncher } from "@/components/assistant/AssistantLauncher";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "PFE-MATCH", template: "%s · PFE-MATCH" },
  description: "Recrutement de PFE au Maroc : profils structurés, preuves vérifiables, score transparent.",
};

const NAV = {
  student: [
    { href: "/student/profile", label: "Mon Profil" },
    { href: "/student/recommendations", label: "Coach & Recommandations" },
    { href: "/student/offers", label: "Offres & Marché" },
    { href: "/student/simulator", label: "Simulateur Et si...?" },
  ],
  company: [{ href: "/company/offers", label: "Mes offres" }],
} as const;

function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight text-slate-900">
      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-[13px] font-bold text-white">P</span>
      PFE-MATCH
    </Link>
  );
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const profile = await getSessionProfile().catch(() => null);
  const links = profile?.hasConsented ? NAV[profile.role] : [];

  return (
    <html lang="fr" className={inter.variable}>
      <body className="min-h-screen font-sans">
        {!isVerificationEnabled() && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-center text-xs font-medium text-amber-900">
            Mode test : vérification désactivée
          </div>
        )}
        <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/80 backdrop-blur supports-[backdrop-filter]:bg-white/70">
          <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4 sm:px-6">
            <Logo />
            <nav className="-mx-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-sm" aria-label="Navigation principale">
              {links.map((l) => (
                <Link key={l.href} href={l.href} className="btn btn-ghost btn-sm text-sm">{l.label}</Link>
              ))}
              {!profile?.hasConsented && <Link href="/offres" className="btn btn-ghost btn-sm text-sm">Offres</Link>}
            </nav>
            <div className="flex items-center gap-2">
              {profile ? (
                <>
                  <Link href="/settings/privacy" className="hidden max-w-[180px] truncate text-xs text-slate-500 hover:text-slate-900 sm:block" title={profile.email}>
                    {profile.email}
                  </Link>
                  <form action="/auth/signout" method="post">
                    <button className="btn btn-secondary btn-sm">Déconnexion</button>
                  </form>
                </>
              ) : (
                <Link href="/login" className="btn btn-primary btn-sm">Connexion</Link>
              )}
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">{children}</main>
        <AssistantLauncher audience={profile?.hasConsented && (profile.role === "student" || profile.role === "company") ? profile.role : "guest"} />
        <footer className="border-t border-slate-200 bg-white">
          <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-6 text-xs text-slate-500 sm:flex-row sm:justify-between sm:px-6">
            <p>© PFE-MATCH · Recrutement de PFE au Maroc</p>
            <div className="flex gap-4">
              <Link href="/settings/privacy" className="hover:text-slate-900">Confidentialité (loi 09-08)</Link>
              <Link href="/status" className="hover:text-slate-900">État du service</Link>
            </div>
          </div>
        </footer>
      </body>
    </html>
  );
}
