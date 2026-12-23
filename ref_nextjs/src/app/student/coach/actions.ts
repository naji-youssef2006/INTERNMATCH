"use server";

import { z } from "zod";
import { getSessionProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRateLimit } from "@/lib/rate-limit";
import { createAgentTools } from "@/lib/agent/tools";
import { runAgent, type AgentResult } from "@/lib/agent/orchestrator";
import { freeLlmFromEnv, rephraseSummary } from "@/lib/agent/rephrase";
import { encodeHypothesis } from "@/lib/whatif";

/** Coach PFE : lecture seule, session et RLS de l'étudiant, aucune écriture en base, chiffres issus des outils. */
export async function askCoach(question: unknown): Promise<AgentResult | { error: string }> {
  const profile = await getSessionProfile().catch(() => null);
  if (!profile) return { error: "Session expirée : reconnectez-vous pour utiliser le coach." };
  if (profile.role !== "student" || !profile.hasConsented) return { error: "Le coach est réservé aux étudiants ayant donné leur consentement." };
  const q = z.string().trim().min(2, "Question trop courte.").max(500, "Question trop longue (500 caractères maximum).").safeParse(question);
  if (!q.success) return { error: q.error.issues[0].message };
  if (!checkRateLimit(`coach:${profile.id}`, 60, 60 * 60 * 1000)) return { error: "Trop de questions en peu de temps : réessayez dans quelques minutes." };
  try {
    const tools = createAgentTools({ db: await createClient(), admin: createAdminClient(), studentId: profile.id });
    return await runAgent(q.data, tools, {
      simHref: (h, appId) => (appId ? `/student/applications/${appId}?sim=${encodeHypothesis(h)}#whatif` : null),
      rephrase: (text) => rephraseSummary(text, freeLlmFromEnv()),
    });
  } catch {
    return { error: "Le coach est momentanément indisponible. Réessayez." };
  }
}
