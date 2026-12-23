import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionProfile } from "@/lib/auth";
import { resolveDestination } from "@/lib/auth-routing";
import { Alert } from "@/components/ui";

export const dynamic = "force-dynamic";


const FEATURES = [
  { t: "Profils structurés", d: "Informations, certifications, projets et expériences choisis dans des listes : des profils enfin comparables." },
  { t: "Preuves vérifiables", d: "Analyse des dépôts GitHub publics et catalogue de certifications : ce qui est prouvé compte davantage." },
  { t: "Score transparent", d: "Le RH choisit les critères et les points ; chaque point du score a une raison lisible." },
  { t: "Décision humaine", d: "Le système classe, il ne refuse jamais. Le candidat sait pourquoi et comment progresser." },
];

export default async function HomePage({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  const { deleted } = await searchParams;
  const profile = await getSessionProfile().catch(() => null);

  // Utilisateur connecté : destination unique selon le rôle (consentement d'abord si nécessaire).
  if (profile) {
    const home = resolveDestination(profile.role);
    redirect(profile.hasConsented ? home : `/consent?next=${encodeURIComponent(home)}`);
  }

  return (
    <div className="space-y-16">
      {deleted && <Alert kind="success">Votre compte et toutes les données liées ont été supprimés.</Alert>}
      <section className="mx-auto max-w-3xl space-y-6 pt-6 text-center">
        <span className="badge badge-blue mx-auto">Projets de fin d&apos;études · Maroc</span>
        <h1 className="text-4xl font-semibold tracking-tight text-slate-900 sm:text-5xl">
          Le recrutement de PFE, <span className="text-brand-600">clair et vérifiable</span>.
        </h1>
        <p className="mx-auto max-w-2xl text-base text-slate-600 sm:text-lg">
          Des profils structurés, des preuves concrètes et un score défini par votre équipe. Le système classe les
          candidatures, il n&apos;en élimine aucune : la décision reste humaine.
        </p>
        <div className="flex flex-col justify-center gap-3 sm:flex-row">
          <Link href="/login?as=student" className="btn btn-primary px-5 py-2.5">Je suis étudiant</Link>
          <Link href="/login?as=company" className="btn btn-secondary px-5 py-2.5">Je recrute</Link>
        </div>
        <Link href="/offres" className="link inline-block text-sm">Parcourir les offres publiées →</Link>
      </section>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {FEATURES.map((f) => (
          <div key={f.t} className="card">
            <h2 className="section-title">{f.t}</h2>
            <p className="mt-1.5 text-sm text-slate-600">{f.d}</p>
          </div>
        ))}
      </section>

      <section className="card grid gap-6 p-6 sm:grid-cols-2 sm:p-8">
        <div className="space-y-2">
          <p className="eyebrow">Étudiants</p>
          <h2 className="text-lg font-semibold">Votre profil, vos preuves, vos pistes</h2>
          <p className="text-sm text-slate-600">Connexion GitHub, analyse automatique de vos dépôts publics, offres triées par compatibilité et explication détaillée de chaque résultat.</p>
        </div>
        <div className="space-y-2">
          <p className="eyebrow">Entreprises</p>
          <h2 className="text-lg font-semibold">Vos critères, votre classement</h2>
          <p className="text-sm text-slate-600">Assistant en 5 étapes, pondérations sur 100, classement expliqué critère par critère et suggestions pour affiner vos offres.</p>
        </div>
      </section>
    </div>
  );
}
