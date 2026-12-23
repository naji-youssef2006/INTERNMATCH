"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { demoLoginEnabled, DEMO_ACCOUNTS } from "@/lib/demo";

/** Connexion rapide aux comptes de démonstration (désactivée en production sauf DEMO_LOGIN_ENABLED=true). */
export async function demoLogin(fd: FormData) {
  const role = z.enum(["student"]).safeParse(fd.get("role"));
  if (!role.success || !demoLoginEnabled()) redirect("/login?error=demo");
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email: DEMO_ACCOUNTS[role.data], password: process.env.DEMO_PASSWORD! });
  if (error) redirect("/login?error=demo");
  redirect("/auth/callback");
}
