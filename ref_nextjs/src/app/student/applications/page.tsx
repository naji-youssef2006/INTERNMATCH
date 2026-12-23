import { redirect } from "next/navigation";

/** Les candidatures font partie de l'espace unique « Offres & Marché » (onglet « Déjà postulées »). */
export default function StudentApplicationsPage() {
  redirect("/student/offers?tab=applied");
}
