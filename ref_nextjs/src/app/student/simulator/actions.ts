"use server";

import { getSessionProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { checkRateLimit } from "@/lib/rate-limit";
import { hypothesisSchema } from "@/lib/whatif";
import { simulateMarketFor } from "@/lib/market-sim-load";
import type { MarketSimResult } from "@/lib/market-sim";

/** Simulation « Et si... ? » sur tout le marché : lecture seule, session et RLS de l'étudiant. */
export async function simulateMarketAction(hypothesis: unknown): Promise<MarketSimResult | { error: string }> {
  const profile = await getSessionProfile();
  if (!profile || profile.role !== "student") return { error: "Accès réservé aux étudiants." };
  const h = hypothesisSchema.safeParse(hypothesis);
  if (!h.success) return { error: "Simulation invalide." };
  if (!checkRateLimit(`whatif-market:${profile.id}`, 300, 60 * 60 * 1000)) return { error: "Trop de simulations, réessaie plus tard." };
  try {
    return await simulateMarketFor(await createClient(), profile.id, h.data);
  } catch {
    return { error: "Simulation impossible." };
  }
}
