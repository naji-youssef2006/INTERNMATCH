import { redirect } from "next/navigation";
import { getSessionProfile } from "@/lib/auth";
import { Alert, PageHeader } from "@/components/ui";
import { deleteMyAccount } from "./actions";

export const dynamic = "force-dynamic";

export default async function PrivacyPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const profile = await getSessionProfile();
  if (!profile) redirect("/login?next=/settings/privacy");
  const { error } = await searchParams;
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader eyebrow="Compte" title="Confidentialité et données" description="Vos droits d'accès, de rectification et de suppression (loi marocaine 09-08, CNDP)." />
      <section className="card space-y-3">
        <h2 className="section-title">Exporter mes données</h2>
        <p className="muted">Téléchargez au format JSON toutes les données associées à votre compte.</p>
        <a href="/settings/privacy/export" className="btn btn-secondary">Télécharger mes données</a>
      </section>
      <section className="card space-y-3 border-red-200">
        <h2 className="section-title text-red-800">Supprimer mon compte</h2>
        <p className="muted">
          Efface définitivement votre profil et toutes les données liées : consentements, certifications, projets,
          preuves, expériences, candidatures et scores. Les journaux sont anonymisés. Cette action est irréversible.
        </p>
        {error && <Alert>{error === "confirm" ? "Tapez SUPPRIMER pour confirmer." : error}</Alert>}
        <form action={deleteMyAccount} className="flex flex-col gap-2 sm:flex-row">
          <input name="confirm" required placeholder="Tapez SUPPRIMER" autoComplete="off" className="input sm:max-w-xs" aria-label="Confirmation" />
          <button className="btn btn-danger">Supprimer définitivement</button>
        </form>
      </section>
    </div>
  );
}
