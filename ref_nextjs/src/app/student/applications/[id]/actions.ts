"use server";

import { z } from "zod";
import { getSessionProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRateLimit } from "@/lib/rate-limit";
import { hypothesisSchema, loadOfferWhatIfContext, loadWhatIfContext, simulateDetailed, type DetailedWhatIf } from "@/lib/whatif";

/** Cible de simulation : une candidature, ou une offre publiée sans candidature (mode simulation). */
export type SimTarget = { applicationId: string } | { offerId: string };
const targetSchema = z.union([z.object({ applicationId: z.uuid() }), z.object({ offerId: z.uuid() })]);

/**
 * Simulation en lecture seule : aucune écriture (les seules requêtes sont des SELECT), aucune candidature créée.
 * Ne renvoie que des valeurs concernant l'étudiant et des agrégats anonymes (rang, effectif). Session et RLS de l'étudiant.
 * Compatibilité : un identifiant seul (chaîne) désigne une candidature.
 */
export async function simulateWhatIfAction(target: SimTarget | string, hypothesis: unknown): Promise<DetailedWhatIf | { error: string }> {
  const profile = await getSessionProfile();
  if (!profile || profile.role !== "student") return { error: "Accès réservé aux étudiants." };
  const t = targetSchema.safeParse(typeof target === "string" ? { applicationId: target } : target);
  const h = hypothesisSchema.safeParse(hypothesis);
  if (!t.success || !h.success) return { error: "Simulation invalide." };
  if (!checkRateLimit(`whatif:${profile.id}`, 300, 60 * 60 * 1000)) return { error: "Trop de simulations, réessayez plus tard." };
  try {
    const supabase = await createClient();
    const admin = createAdminClient();
    const ctx = "applicationId" in t.data
      ? await loadWhatIfContext(supabase, admin, profile.id, t.data.applicationId)
      : await loadOfferWhatIfContext(supabase, admin, profile.id, t.data.offerId);
    return await simulateDetailed(ctx, h.data, supabase);
  } catch {
    return { error: "Simulation impossible." };
  }
}
