import { redirect } from "next/navigation";
import { getSessionProfile } from "@/lib/auth";
import { safeNextPath } from "@/lib/paths";
import { CONSENT_POLICY_VERSION } from "@/lib/config";
import { acceptConsent } from "./actions";

export const dynamic = "force-dynamic";

export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const sp = await searchParams;
  const next = safeNextPath(sp.next);
  const profile = await getSessionProfile();
  if (!profile) redirect(`/login?next=${encodeURIComponent("/consent")}`);
  if (profile.hasConsented) redirect(next);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="page-title">Protection de vos données personnelles</h1>
      <p className="text-sm text-slate-600">
        Conformément à la loi marocaine n° 09-08 (CNDP). Version de la politique : {CONSENT_POLICY_VERSION}.
      </p>

      <div className="space-y-4 card text-sm leading-relaxed">
        <section>
          <h2 className="section-title">Finalité</h2>
          <p>
            Mise en relation entre étudiants et entreprises, et classement des candidatures pour des
            projets de fin d&apos;études (PFE). Aucun rejet n&apos;est automatique : la décision finale est
            toujours prise par une personne.
          </p>
        </section>
        <section>
          <h2 className="section-title">Données collectées</h2>
          <p>
            Nom, email, téléphone (facultatif), ville, établissement, niveau et filière d&apos;études,
            certifications, projets (et signaux publics de vos dépôts GitHub publics), expériences.
            Nous ne demandons ni CIN, ni date de naissance, ni photo, ni situation familiale.
            L&apos;établissement, le nom, le genre et l&apos;âge n&apos;entrent pas dans le score.
          </p>
        </section>
        <section>
          <h2 className="section-title">Destinataires</h2>
          <p>
            Uniquement les entreprises auxquelles vous postulez, et l&apos;équipe PFE-MATCH pour la
            validation des référentiels. Aucune donnée personnelle n&apos;est envoyée à un modèle d&apos;IA.
          </p>
        </section>
        <section>
          <h2 className="section-title">Durée de conservation</h2>
          <p>
            Tant que votre compte est actif. La suppression du compte efface votre profil et toutes
            les données liées ; les journaux sont anonymisés.
          </p>
        </section>
        <section>
          <h2 className="section-title">Vos droits</h2>
          <p>
            Accès, rectification, opposition et suppression, depuis la page « Confidentialité » de
            votre compte.
          </p>
        </section>
      </div>

      {sp.error && (
        <p role="alert" className="alert alert-error">
          Vous devez cocher la case pour continuer.
        </p>
      )}

      <form action={acceptConsent} className="space-y-4">
        <input type="hidden" name="next" value={next} />
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="accept" value="yes" required className="mt-1" />
          J&apos;ai lu ces informations et j&apos;accepte le traitement de mes données pour la finalité
          décrite ci-dessus.
        </label>
        <button className="btn btn-primary">Accepter et continuer</button>
      </form>
    </div>
  );
}
