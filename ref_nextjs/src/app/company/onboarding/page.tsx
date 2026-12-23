import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/company/server";
import { createCompany } from "../actions";

export const dynamic = "force-dynamic";

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { company } = await requireCompany("/company/onboarding", false);
  if (company) redirect("/company/offers");
  const { error } = await searchParams;
  const input = "input";
  return (
    <div className="mx-auto max-w-lg space-y-4">
      <h1 className="page-title">Votre entreprise</h1>
      <p className="text-sm text-slate-600">
        Créez la fiche de votre entreprise pour publier des offres de PFE. Elle reste « non vérifiée » jusqu&apos;à la
        validation par l&apos;équipe PFE-MATCH.
      </p>
      {error && <p role="alert" className="alert alert-error">{error}</p>}
      <form action={createCompany} className="space-y-3 card">
        <input name="name" required placeholder="Nom de l'entreprise *" className={input} />
        <input name="city" placeholder="Ville" className={input} />
        <input name="sector" placeholder="Secteur (ex. banque, conseil)" className={input} />
        <input name="website" type="url" placeholder="https://www.exemple.ma" className={input} />
        <button className="btn btn-primary">Créer</button>
      </form>
    </div>
  );
}
