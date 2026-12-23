"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadStudentData } from "@/lib/profile/server";
import { canApply } from "@/lib/profile/completeness";
import { computeAndStoreScore } from "@/lib/scoring/load";
import { isOfferOpen } from "@/lib/offers/time";

export async function applyToOffer(fd: FormData) {
  const profile = await getSessionProfile();
  if (!profile || profile.role !== "student" || !profile.hasConsented) redirect("/login");
  const id = z.uuid().safeParse(fd.get("offer_id"));
  if (!id.success) redirect("/student/offers");
  const back = `/student/offers/${id.data}`;
  const supabase = await createClient();

  const d = await loadStudentData(supabase, profile.id);
  const ok = canApply({
    ...(d.profile ?? {}),
    institution_id: (d.student?.institution_id as string | null) ?? null,
    institution_free_text: (d.student?.institution_free_text as string | null) ?? null,
    study_level: (d.student?.study_level as string | null) ?? null,
    projects: d.projects, certificationsCount: d.certificationsCount, experiencesCount: d.experiences.length,
  });
  if (!ok) redirect(`${back}?error=${encodeURIComponent("Terminez l'étape 1 et ajoutez un projet ou une certification avant de postuler.")}`);

  // Phase 11 : date limite (contrôlée aussi par la RLS, migration 0010).
  const { data: offer } = await supabase.from("pfe_offers").select("*").eq("id", id.data).maybeSingle();
  if (!offer || !isOfferOpen(offer)) redirect(`${back}?error=${encodeURIComponent("Les candidatures sont closes pour cette offre.")}`);

  // RLS : l'étudiant ne crée que sa propre candidature, sur une offre publiée, au statut « submitted ».
  const { data: app, error } = await supabase
    .from("applications").insert({ offer_id: id.data, student_id: profile.id }).select("id").single();
  if (error || !app) redirect(`${back}?error=${encodeURIComponent(error?.code === "23505" ? "Vous avez déjà postulé." : "Candidature impossible.")}`);
  // Score calculé immédiatement (une seconde tentative en cas d'erreur transitoire). La candidature reste
  // enregistrée même si le calcul échoue : le bouton « Recalculer » du RH ou un changement de règles la notera.
  const admin = createAdminClient();
  try {
    await computeAndStoreScore(admin, app!.id);
  } catch {
    try {
      await computeAndStoreScore(admin, app!.id);
    } catch (e) {
      await admin.from("audit_log").insert({ actor_id: profile.id, action: "score.failed", entity: "applications", entity_id: app!.id, payload: { error: String((e as Error).message).slice(0, 200) } });
    }
  }
  revalidatePath("/student", "layout"); // offres, candidatures, recommandations relisent des données fraîches
  revalidatePath(`/company/offers/${id.data}/candidates`);
  redirect(`${back}?applied=1`);
}
