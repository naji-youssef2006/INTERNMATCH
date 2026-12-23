"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { CONSENT_POLICY_VERSION, CONSENT_PURPOSE } from "@/lib/config";
import { safeNextPath } from "@/lib/paths";

const schema = z.object({ accept: z.literal("yes"), next: z.string().optional() });

export async function acceptConsent(formData: FormData) {
  const rawNext = formData.get("next");
  const parsed = schema.safeParse({
    accept: formData.get("accept"),
    next: typeof rawNext === "string" ? rawNext : undefined,
  });
  const next = safeNextPath(typeof rawNext === "string" ? rawNext : null);
  if (!parsed.success) redirect(`/consent?error=1&next=${encodeURIComponent(next)}`);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // Insertion sous l'identité de l'utilisateur : la RLS impose profile_id = auth.uid().
  const { error } = await supabase.from("consents").insert({
    profile_id: user.id,
    purpose: CONSENT_PURPOSE,
    policy_version: CONSENT_POLICY_VERSION,
  });
  if (error) throw new Error("Impossible d'enregistrer le consentement.");

  redirect(next);
}
