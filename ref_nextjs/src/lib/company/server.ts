import "server-only";

import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSessionProfile, type SessionProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ensureCompanyFor } from "@/lib/company/ensure";
import { isCompanyEmail } from "@/lib/access";

/** Espace entreprise : rôle « company » ET email autorisé (double contrôle, en plus du proxy et de la base). */
const canUseCompanySpace = (p: SessionProfile) => p.role === "company" && isCompanyEmail(p.email);

export type CompanyCtx = {
  profile: SessionProfile;
  supabase: SupabaseClient;
  company: { id: string; name: string; city: string | null; verified_by_admin: boolean; logo_url?: string | null } | null;
};

async function load(): Promise<CompanyCtx | null> {
  const profile = await getSessionProfile();
  if (!profile || !canUseCompanySpace(profile) || !profile.hasConsented) return null;
  const supabase = await createClient();
  const query = (cols: string) => supabase.from("company_members").select(`companies(${cols})`).eq("profile_id", profile.id).limit(1).maybeSingle();
  // Tolérant avant la migration 0010 (colonne logo_url absente).
  let res = await query("id, name, city, verified_by_admin, logo_url");
  if (res.error) res = await query("id, name, city, verified_by_admin");
  const company = ((res.data as { companies?: unknown } | null)?.companies ?? null) as CompanyCtx["company"];
  return { profile, supabase, company };
}

/** RH connecté, consentement donné ; redirige vers l'onboarding s'il n'a pas d'entreprise. */
export async function requireCompany(nextPath: string, needCompany = true): Promise<CompanyCtx> {
  const profile = await getSessionProfile();
  if (!profile) redirect(`/login?as=company&next=${encodeURIComponent(nextPath)}`);
  if (!canUseCompanySpace(profile)) redirect("/student/profile");
  if (!profile.hasConsented) redirect(`/consent?next=${encodeURIComponent(nextPath)}`);
  let ctx = (await load())!;
  if (needCompany && !ctx.company) {
    // Phase 11 : fiche entreprise créée automatiquement (non vérifiée) => accès direct à « Mes offres ».
    await ensureCompanyFor(createAdminClient(), profile);
    ctx = (await load())!;
    if (!ctx.company) redirect("/company/onboarding");
  }
  return ctx;
}

/** Pour les actions serveur. */
export async function assertCompany(): Promise<CompanyCtx & { company: NonNullable<CompanyCtx["company"]> }> {
  const ctx = await load();
  if (!ctx?.company) throw new Error("Accès réservé aux recruteurs d'une entreprise.");
  return ctx as CompanyCtx & { company: NonNullable<CompanyCtx["company"]> };
}

export type OfferDefaults = {
  weights: { projects: number; certifications: number; experiences: number };
  tierPoints: Record<"1" | "2" | "3", number>;
  cert: { cap_points: number; max_certs_per_category: number; expired_factor: number };
  project: { required_tool: number; desired_tool: number; task: number; reliability_signal: number };
  experience: { over_24m: number; "12_24m": number; under_12m: number; mission: number; position_type: number; sector: number };
};

/** Valeurs par défaut configurables (app_config, section 19). */
export async function loadOfferDefaults(db: SupabaseClient): Promise<OfferDefaults> {
  const { data } = await db.from("app_config").select("key, value").in("key", [
    "default_weights", "default_tier_points", "default_cert_settings", "default_project_points", "default_experience_points",
  ]);
  const c = Object.fromEntries((data ?? []).map((r) => [r.key, r.value])) as Record<string, never>;
  return {
    weights: c.default_weights ?? { projects: 45, certifications: 35, experiences: 20 },
    tierPoints: c.default_tier_points ?? { 1: 5, 2: 3, 3: 1 },
    cert: c.default_cert_settings ?? { cap_points: 10, max_certs_per_category: 2, expired_factor: 0.5 },
    project: c.default_project_points ?? { required_tool: 3, desired_tool: 1, task: 2, reliability_signal: 1 },
    experience: c.default_experience_points ?? { over_24m: 5, "12_24m": 3, under_12m: 1, mission: 2, position_type: 0, sector: 0 },
  };
}
