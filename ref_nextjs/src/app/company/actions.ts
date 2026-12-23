"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionProfile } from "@/lib/auth";
import { assertCompany } from "@/lib/company/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { CATEGORY_IDS } from "@/lib/import/mappers";
import { slugify } from "@/lib/import/normalize";
import { POSITION_TYPES } from "@/lib/profile/schemas";
import { criteriaPresence, ScoringError, validateRules } from "@/lib/scoring/engine";
import { loadOfferRules, recomputeOffer } from "@/lib/scoring/load";
import { type OfferDraft } from "@/lib/prefill/offer";
import { extractOfferDraft } from "@/lib/prefill/offer-ai";
import { ensureOfferImageBucket, isMissingImageColumn, isOfferImageUrl, OFFER_IMAGE_BUCKET, offerImagePath, validateOfferImage } from "@/lib/offers/images";
import { loadPrefillDictionary } from "@/lib/prefill/dictionary";
import { checkRateLimit } from "@/lib/rate-limit";
import { localInputToIso } from "@/lib/offers/time";
import { loadRankedCandidates } from "@/lib/company/candidates";
import { selectTopN } from "@/lib/company/ensure";
import { firstName, renderSubject, renderTemplate, sendEmail } from "@/lib/email";
import { displayScore } from "@/lib/scoring/engine";

const s = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
};
const all = (fd: FormData, k: string) => fd.getAll(k).filter((v): v is string => typeof v === "string" && v !== "");
const pts = z.coerce.number().min(0).max(100);
const uuid = z.uuid();
/** Redirige en signalant l'erreur, et le champ concerné si connu (les saisies sont conservées par le brouillon). */
/**
 * Les pages étudiantes sont dynamiques ; on invalide aussi le cache du routeur pour que toute offre publiée,
 * modifiée ou clôturée apparaisse immédiatement côté étudiant (offres, simulateur, recommandations).
 */
function revalidateStudentOffers() {
  revalidatePath("/student", "layout");
  revalidatePath("/student/offers");
  revalidatePath("/student/simulator");
  revalidatePath("/student/recommendations");
  revalidatePath("/offers", "layout");
}
const fail = (path: string, msg: string, field?: string): never =>
  redirect(`${path}?error=${encodeURIComponent(msg)}${field ? `&field=${encodeURIComponent(field)}` : ""}`);

/* ------------------------------ Onboarding ------------------------------ */

export async function createCompany(fd: FormData) {
  const profile = await getSessionProfile();
  if (!profile || profile.role !== "company" || !profile.hasConsented) redirect("/login?as=company");
  const parsed = z.object({
    name: z.string().trim().min(2).max(200), city: z.string().trim().max(80).nullable(),
    sector: z.string().trim().max(80).nullable(), website: z.url().max(300).nullable(),
  }).safeParse({ name: s(fd, "name"), city: s(fd, "city"), sector: s(fd, "sector"), website: s(fd, "website") });
  if (!parsed.success) fail("/company/onboarding", "Nom obligatoire, site web en URL complète.");

  // company_members n'est modifiable qu'avec la clé service : l'entreprise reste non vérifiée jusqu'à l'admin.
  const admin = createAdminClient();
  const { data: existing } = await admin.from("company_members").select("company_id").eq("profile_id", profile.id).limit(1);
  if (existing?.length) redirect("/company/offers");
  const { data: company, error } = await admin.from("companies")
    .insert({ ...parsed.data!, source: "self_registered", claimed_by: profile.id, verified_by_admin: false })
    .select("id").single();
  if (error || !company) fail("/company/onboarding", "Création impossible.");
  await admin.from("company_members").insert({ company_id: company!.id, profile_id: profile.id, member_role: "owner" });
  await admin.from("audit_log").insert({ actor_id: profile.id, action: "company.created", entity: "companies", entity_id: company!.id });
  redirect("/company/offers");
}

/* ------------------------------ Assistant : étape 1 ------------------------------ */

const offerSchema = z.object({
  title: z.string().trim().min(3).max(150),
  city: z.string().trim().max(80).nullable(),
  duration_months: z.coerce.number().int().min(1).max(12).nullable(),
  start_date: z.iso.date().nullable(),
  description: z.string().trim().max(10_000).nullable(),
  domain_category_id: z.enum(CATEGORY_IDS).nullable(),
  positions: z.coerce.number().int().min(1).max(100),
  profile_mode: z.enum(["standard", "balanced", "specialist"]),
  // Phase 11 : date limite de candidature (future) et logo spécifique facultatif.
  deadline_at: z.iso.datetime({ offset: true }).nullable().refine((v) => !v || new Date(v).getTime() > Date.now(), "La date limite doit être dans le futur."),
  logo_url: z.url({ protocol: /^https$/ }).max(500).nullable(),
  // Photo de l'offre : uniquement une image du bucket offer-images (téléversée par uploadOfferImageAction).
  image_url: z.url({ protocol: /^https$/ }).max(600).nullable().refine((v) => !v || isOfferImageUrl(v), "Image invalide."),
});

export async function saveOfferStep1(fd: FormData) {
  const { supabase, company, profile } = await assertCompany();
  const id = s(fd, "id");
  const back = id ? `/company/offers/${id}/edit/1` : "/company/offers/new";
  if (id && !uuid.safeParse(id).success) fail(back, "Offre invalide.");
  const parsed = offerSchema.safeParse({
    title: s(fd, "title"), city: s(fd, "city"), duration_months: s(fd, "duration_months"), start_date: s(fd, "start_date"),
    description: s(fd, "description"), domain_category_id: s(fd, "domain_category_id"), positions: s(fd, "positions") ?? 1,
    profile_mode: s(fd, "profile_mode") ?? "standard",
    deadline_at: localInputToIso(s(fd, "deadline_at")),
    logo_url: s(fd, "logo_url"),
    image_url: s(fd, "image_url"),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = String(issue?.path[0] ?? "");
    const MSG: Record<string, string> = {
      title: "Titre obligatoire (3 caractères minimum).", duration_months: "Durée entre 1 et 12 mois.",
      start_date: "Date invalide.", positions: "Nombre de postes entre 1 et 100.", profile_mode: "Stratégie invalide.",
      deadline_at: "La date limite doit être dans le futur.", logo_url: "Le logo doit être une URL https.", image_url: "Image invalide : téléversez-la à nouveau.",
    };
    fail(back, MSG[field] ?? "Vérifiez les champs de l'offre.", field || undefined);
  }

  let offerId = id;
  if (id) {
    let { error } = await supabase.from("pfe_offers").update(parsed.data!).eq("id", id);
    // Migration 0012 non appliquée : enregistrement sans la photo plutôt qu'un échec.
    if (isMissingImageColumn(error)) ({ error } = await supabase.from("pfe_offers").update({ ...parsed.data!, image_url: undefined }).eq("id", id));
    if (error) fail(back, "Enregistrement impossible.");
    await recomputeOffer(createAdminClient(), id); // la stratégie change le score
  } else {
    const slug = `${slugify(parsed.data!.title).slice(0, 60)}-${crypto.randomUUID().slice(0, 6)}`;
    const row = { ...parsed.data!, slug, company_id: company.id, created_by: profile.id, status: "draft" };
    let { data, error } = await supabase.from("pfe_offers").insert(row).select("id").single();
    if (isMissingImageColumn(error)) ({ data, error } = await supabase.from("pfe_offers").insert({ ...row, image_url: undefined }).select("id").single());
    if (error || !data) fail(back, "Création impossible.");
    offerId = data!.id;
  }
  revalidateStudentOffers();
  redirect(`/company/offers/${offerId}/edit/2`);
}

/**
 * Téléverse la photo d'une offre (PNG, JPEG, WebP, 3 Mo max) dans offer-images/<company_id>/ et renvoie son URL
 * publique. Type vérifié sur les octets ; l'ancienne image de l'entreprise est supprimée si elle est remplacée.
 */
export async function uploadOfferImageAction(fd: FormData): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const { company, profile } = await assertCompany();
  if (!checkRateLimit(`offer-image:${profile.id}`, 40, 60 * 60 * 1000)) return { ok: false, error: "Trop de téléversements, réessayez plus tard." };
  const file = fd.get("file");
  if (!(file instanceof File)) return { ok: false, error: "Aucun fichier." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const v = validateOfferImage(file.size, bytes.slice(0, 16));
  if (!v.ok) return v;
  const admin = createAdminClient();
  try {
    await ensureOfferImageBucket(admin);
    const path = `${company.id}/${crypto.randomUUID()}.${v.ext}`;
    const up = await admin.storage.from(OFFER_IMAGE_BUCKET).upload(path, bytes, { contentType: v.type, cacheControl: "31536000", upsert: false });
    if (up.error) return { ok: false, error: "Téléversement impossible." };
    const previous = s(fd, "previous");
    if (previous && isOfferImageUrl(previous) && offerImagePath(previous).startsWith(`${company.id}/`)) {
      await admin.storage.from(OFFER_IMAGE_BUCKET).remove([offerImagePath(previous)]);
    }
    return { ok: true, url: admin.storage.from(OFFER_IMAGE_BUCKET).getPublicUrl(path).data.publicUrl };
  } catch {
    return { ok: false, error: "Téléversement impossible." };
  }
}

/** Vérifie l'appartenance via la RLS (l'offre n'est visible que pour les membres de l'entreprise). */
async function ownOffer(fd: FormData) {
  const ctx = await assertCompany();
  const id = uuid.safeParse(s(fd, "offer_id"));
  if (!id.success) throw new Error("Offre invalide.");
  const { data } = await ctx.supabase.from("pfe_offers").select("id, status").eq("id", id.data).eq("company_id", ctx.company.id).maybeSingle();
  if (!data) throw new Error("Offre introuvable.");
  return { ...ctx, offerId: data.id };
}

async function replaceRows(db: Awaited<ReturnType<typeof ownOffer>>["supabase"], table: string, offerId: string, rows: object[]) {
  const del = await db.from(table).delete().eq("offer_id", offerId);
  if (del.error) throw new Error(del.error.message);
  if (rows.length) {
    const ins = await db.from(table).insert(rows);
    if (ins.error) throw new Error(ins.error.message);
  }
}

async function audit(actor: string, offerId: string, action: string, payload: unknown) {
  await createAdminClient().from("audit_log").insert({ actor_id: actor, action, entity: "pfe_offers", entity_id: offerId, payload });
}

/* ------------------------------ Étape 2 : certifications ------------------------------ */

export async function saveOfferStep2(fd: FormData) {
  const { supabase, offerId, profile } = await ownOffer(fd);
  const back = `/company/offers/${offerId}/edit/2`;
  const cats = all(fd, "categories").filter((c) => (CATEGORY_IDS as readonly string[]).includes(c));
  const rows: object[] = [];
  for (const c of cats) {
    for (const tier of [1, 2, 3] as const) {
      const p = pts.safeParse(s(fd, `points_${c}_${tier}`) ?? s(fd, `points_${tier}`));
      if (!p.success) fail(back, "Points invalides (0 à 100).");
      rows.push({ offer_id: offerId, category_id: c, tier, points: p.data! });
    }
  }
  const settings = z.object({
    cap_points: z.coerce.number().min(1).max(1000),
    max_certs_per_category: z.coerce.number().int().min(1).max(20),
    expired_factor: z.coerce.number().min(0).max(1),
  }).safeParse({ cap_points: s(fd, "cap_points"), max_certs_per_category: s(fd, "max_certs_per_category"), expired_factor: s(fd, "expired_factor") });
  if (!settings.success) fail(back, "Paramètres invalides (plafond ≥ 1, facteur entre 0 et 1).");

  await replaceRows(supabase, "offer_cert_rules", offerId, rows);
  const up = await supabase.from("offer_cert_settings").upsert({ offer_id: offerId, ...settings.data! }, { onConflict: "offer_id" });
  if (up.error) fail(back, "Enregistrement impossible.");
  await audit(profile.id, offerId, "offer.cert_rules.updated", { categories: cats, settings: settings.data });
  await recomputeOffer(createAdminClient(), offerId);
  revalidateStudentOffers();
  redirect(`/company/offers/${offerId}/edit/3`);
}

/* ------------------------------ Étape 3 : expériences ------------------------------ */

export async function saveOfferStep3(fd: FormData) {
  const { supabase, offerId, profile } = await ownOffer(fd);
  const back = `/company/offers/${offerId}/edit/3`;
  const rows: { offer_id: string; criterion: string; value: string; points: number }[] = [];
  const add = (criterion: string, value: string, raw: string | null) => {
    const p = pts.safeParse(raw ?? "0");
    if (!p.success) fail(back, "Points invalides (0 à 100).");
    rows.push({ offer_id: offerId, criterion, value, points: p.data! });
  };
  if (fd.get("use_duration") === "on") {
    for (const v of ["over_24m", "12_24m", "under_12m"]) add("duration", v, s(fd, `duration_${v}`));
  }
  const { data: missions } = await supabase.from("mission_taxonomy").select("mission_id");
  const valid = new Set((missions ?? []).map((m) => m.mission_id));
  for (const m of all(fd, "missions").filter((x) => valid.has(x))) add("mission", m, s(fd, "mission_points"));
  for (const t of all(fd, "position_types").filter((x) => (POSITION_TYPES as readonly string[]).includes(x))) add("position_type", t, s(fd, `pt_${t}`));
  for (const sec of all(fd, "sectors").map((x) => x.slice(0, 80))) add("sector", sec, s(fd, `sector_${sec}`));

  await replaceRows(supabase, "offer_experience_rules", offerId, rows);
  await audit(profile.id, offerId, "offer.experience_rules.updated", { count: rows.length });
  await recomputeOffer(createAdminClient(), offerId);
  revalidateStudentOffers();
  redirect(`/company/offers/${offerId}/edit/4`);
}

/* ------------------------------ Étape 4 : projets ------------------------------ */

const SIGNALS = ["public_link", "active_repo", "role_specified"] as const;

export async function saveOfferStep4(fd: FormData) {
  const { supabase, offerId, profile } = await ownOffer(fd);
  const back = `/company/offers/${offerId}/edit/4`;
  const p = (k: string) => {
    const r = pts.safeParse(s(fd, k));
    if (!r.success) fail(back, "Points invalides (0 à 100).");
    return r.data!;
  };
  const required = [...new Set(all(fd, "required_tools"))];
  const desired = [...new Set(all(fd, "desired_tools"))].filter((x) => !required.includes(x));
  const ids = [...required, ...desired];
  const { data: skills } = ids.length ? await supabase.from("skills").select("skill_id").in("skill_id", ids) : { data: [] };
  const known = new Set((skills ?? []).map((x) => x.skill_id));
  const { data: tasks } = await supabase.from("task_taxonomy").select("task_id");
  const validTasks = new Set((tasks ?? []).map((t) => t.task_id));

  const rows = [
    ...required.filter((x) => known.has(x)).map((skill_id) => ({ offer_id: offerId, criterion: "required_tool", skill_id, value: null, points: p("points_required") })),
    ...desired.filter((x) => known.has(x)).map((skill_id) => ({ offer_id: offerId, criterion: "desired_tool", skill_id, value: null, points: p("points_desired") })),
    ...all(fd, "tasks").filter((t) => validTasks.has(t)).map((value) => ({ offer_id: offerId, criterion: "task", skill_id: null, value, points: p("points_task") })),
    ...all(fd, "signals").filter((x) => (SIGNALS as readonly string[]).includes(x)).map((value) => ({ offer_id: offerId, criterion: "reliability_signal", skill_id: null, value, points: p("points_signal") })),
  ];
  await replaceRows(supabase, "offer_project_rules", offerId, rows);
  await audit(profile.id, offerId, "offer.project_rules.updated", { count: rows.length });
  await recomputeOffer(createAdminClient(), offerId);
  revalidateStudentOffers();
  redirect(`/company/offers/${offerId}/edit/5`);
}

/* ------------------------------ Étape 5 : pondérations ------------------------------ */

export async function saveOfferStep5(fd: FormData) {
  const { supabase, offerId, profile } = await ownOffer(fd);
  const back = `/company/offers/${offerId}/edit/5`;
  const w = z.object({
    w_projects: z.coerce.number().min(0).max(100),
    w_certifications: z.coerce.number().min(0).max(100),
    w_experiences: z.coerce.number().min(0).max(100),
  }).safeParse({ w_projects: s(fd, "w_projects"), w_certifications: s(fd, "w_certifications"), w_experiences: s(fd, "w_experiences") });
  if (!w.success) fail(back, "Pondérations invalides.", String(w.error.issues[0]?.path[0] ?? "w_projects"));
  const rules = await loadOfferRules(supabase, offerId);
  rules.weights = { projects: w.data!.w_projects, certifications: w.data!.w_certifications, experiences: w.data!.w_experiences };
  try {
    validateRules(rules);
  } catch (e) {
    fail(back, e instanceof ScoringError ? e.message : "Pondérations invalides.");
  }
  const up = await supabase.from("offer_weights").upsert({ offer_id: offerId, ...w.data! }, { onConflict: "offer_id" });
  if (up.error) fail(back, "Enregistrement impossible.");
  await audit(profile.id, offerId, "offer.weights.updated", w.data);
  await recomputeOffer(createAdminClient(), offerId);
  revalidateStudentOffers();
  revalidatePath(`/company/offers/${offerId}`);
  redirect(`/company/offers/${offerId}`);
}

/* ------------------------------ Publication ------------------------------ */

export async function setOfferStatus(fd: FormData) {
  const { supabase, offerId, profile } = await ownOffer(fd);
  const status = z.enum(["published", "closed", "draft"]).parse(s(fd, "status"));
  if (status === "published") {
    const rules = await loadOfferRules(supabase, offerId);
    try {
      validateRules(rules);
      const has = criteriaPresence(rules);
      if (!has.projects && !has.certifications && !has.experiences) throw new ScoringError("Aucun critère défini.");
    } catch (e) {
      fail(`/company/offers/${offerId}`, e instanceof ScoringError ? `Publication impossible : ${e.message}` : "Publication impossible.");
    }
  }
  // published_at toujours renseigné à la publication (tri « récentes », radar des tendances, JSON-LD).
  const { data: updated, error } = await supabase.from("pfe_offers")
    .update({ status, ...(status === "published" ? { published_at: new Date().toISOString() } : {}) })
    .eq("id", offerId).select("id, status, published_at").maybeSingle();
  if (error || !updated || updated.status !== status || (status === "published" && !updated.published_at)) {
    console.error("[offers] changement de statut non appliqué", { offerId, status, error: error?.message ?? null });
    fail(`/company/offers/${offerId}`, "Changement de statut impossible : réessayez.");
  }
  await audit(profile.id, offerId, `offer.${status}`, null);
  revalidatePath(`/company/offers/${offerId}`);
  revalidatePath("/company/offers");
  revalidateStudentOffers();
  redirect(`/company/offers/${offerId}`);
}

/* ------------------------------ Phase 5 : décisions humaines ------------------------------ */

const DECISIONS = ["shortlisted", "interview", "rejected", "accepted", "submitted"] as const;

/** Seul un humain change le statut d'une candidature ; chaque action est journalisée. */
export async function decideApplication(fd: FormData) {
  const { supabase, company, profile } = await assertCompany();
  const appId = uuid.safeParse(s(fd, "application_id"));
  const decision = z.enum(DECISIONS).safeParse(s(fd, "decision"));
  if (!appId.success || !decision.success) throw new Error("Décision invalide.");
  const reason = s(fd, "reason")?.slice(0, 1000) ?? null;

  const { data: app } = await supabase.from("applications")
    .select("id, offer_id, status, pfe_offers!inner(company_id)").eq("id", appId.data).maybeSingle();
  const offer = app ? (app.pfe_offers as unknown as { company_id: string }) : null;
  if (!app || offer?.company_id !== company.id) throw new Error("Candidature introuvable.");
  const back = `/company/offers/${app.offer_id}/candidates/${app.id}`;
  if (decision.data === "rejected" && !reason) fail(back, "Un motif est obligatoire pour refuser une candidature.");

  const up = await supabase.from("applications").update({ status: decision.data }).eq("id", app.id);
  if (up.error) fail(back, "Mise à jour impossible.");
  await supabase.from("human_decisions").insert({ application_id: app.id, decided_by: profile.id, decision: decision.data, reason });
  await createAdminClient().from("audit_log").insert({
    actor_id: profile.id, action: `application.${decision.data}`, entity: "applications", entity_id: app.id,
    payload: { from: app.status, to: decision.data, reason },
  });
  revalidatePath(`/company/offers/${app.offer_id}/candidates`);
  redirect(back);
}

export async function recomputeOfferAction(fd: FormData) {
  const { offerId, profile } = await ownOffer(fd);
  const n = await recomputeOffer(createAdminClient(), offerId);
  revalidateStudentOffers();
  await audit(profile.id, offerId, "offer.scores.recomputed", { applications: n });
  redirect(`/company/offers/${offerId}/candidates?recomputed=${n}`);
}

/* ------------------------------ Phase 11 : fiche entreprise, sélection, emails ------------------------------ */

const LOGO_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const LOGO_MAX = 1024 * 1024;

/** Nom, ville et logo (URL https ou fichier téléversé dans le stockage public « logos »). */
export async function updateCompanyProfile(fd: FormData) {
  const { supabase, company, profile } = await assertCompany();
  const back = "/company/offers";
  const parsed = z.object({
    name: z.string().trim().min(2).max(200), city: z.string().trim().max(80).nullable(),
    logo_url: z.url({ protocol: /^https$/ }).max(500).nullable(),
  }).safeParse({ name: s(fd, "name"), city: s(fd, "city"), logo_url: s(fd, "logo_url") });
  if (!parsed.success) fail(back, "Nom obligatoire ; le logo doit être une URL https.");
  let logo = parsed.data!.logo_url;
  const file = fd.get("logo_file");
  if (file instanceof File && file.size > 0) {
    const ext = LOGO_TYPES[file.type];
    if (!ext || file.size > LOGO_MAX) fail(back, "Logo : PNG, JPEG ou WebP de 1 Mo maximum.");
    const admin = createAdminClient();
    await admin.storage.createBucket("logos", { public: true, fileSizeLimit: LOGO_MAX, allowedMimeTypes: Object.keys(LOGO_TYPES) }).catch(() => undefined);
    const path = `${company.id}/${Date.now()}.${ext}`;
    const up = await admin.storage.from("logos").upload(path, new Uint8Array(await file.arrayBuffer()), { contentType: file.type, upsert: true });
    if (up.error) fail(back, "Téléversement du logo impossible.");
    logo = admin.storage.from("logos").getPublicUrl(path).data.publicUrl;
  }
  const { error } = await supabase.from("companies").update({ name: parsed.data!.name, city: parsed.data!.city, logo_url: logo }).eq("id", company.id);
  if (error) fail(back, "Enregistrement impossible (migration 0010 appliquée ?).");
  await audit(profile.id, company.id, "company.profile.updated", { logo: Boolean(logo) });
  revalidatePath(back);
  revalidateStudentOffers();
  redirect(`${back}?saved=1`);
}

/** Admission libre par le RH : candidats cochés, ou N premiers du classement (hors refusés). */
export async function admitApplications(fd: FormData) {
  const { supabase, offerId, profile } = await ownOffer(fd);
  const back = `/company/offers/${offerId}/candidates`;
  const topN = s(fd, "mode") === "top" ? s(fd, "top_n") ?? "" : null;
  if (topN === "") fail(back, "Indiquez le nombre N de candidats à admettre.");
  let ids = all(fd, "app_ids").filter((x) => uuid.safeParse(x).success);
  if (topN) {
    const n = z.coerce.number().int().min(1).max(1000).safeParse(topN);
    if (!n.success) fail(back, "Nombre de candidats invalide.");
    ids = selectTopN(await loadRankedCandidates(supabase, offerId), n.data!).map((r) => r.applicationId);
  }
  if (!ids.length) fail(back, "Sélectionnez au moins un candidat.");
  const { data: apps } = await supabase.from("applications").select("id, status").eq("offer_id", offerId).in("id", ids);
  const todo = (apps ?? []).filter((a) => a.status !== "accepted");
  if (todo.length) {
    const up = await supabase.from("applications").update({ status: "accepted" }).in("id", todo.map((a) => a.id));
    if (up.error) fail(back, "Admission impossible.");
    await supabase.from("human_decisions").insert(todo.map((a) => ({ application_id: a.id, decided_by: profile.id, decision: "accepted", reason: topN ? `Sélection des ${topN} premiers` : "Sélection manuelle" })));
    await createAdminClient().from("audit_log").insert(todo.map((a) => ({
      actor_id: profile.id, action: "application.accepted", entity: "applications", entity_id: a.id, payload: { from: a.status, to: "accepted", bulk: true },
    })));
  }
  revalidatePath(back);
  redirect(`${back}?admitted=${todo.length}`);
}

/** Email personnalisé aux candidats admis : envoi Resend si configuré, sinon enregistrement dans email_outbox. */
export async function sendSelectionEmail(fd: FormData) {
  const { supabase, offerId, profile, company } = await ownOffer(fd);
  const back = `/company/offers/${offerId}/candidates`;
  const parsed = z.object({ subject: z.string().trim().min(3).max(200), body: z.string().trim().min(10).max(5000) })
    .safeParse({ subject: s(fd, "subject"), body: s(fd, "body") });
  if (!parsed.success) fail(back, "Objet (3 caractères min.) et message (10 caractères min.) obligatoires.", "subject");
  if (!checkRateLimit(`email:${profile.id}`, 20, 60 * 60 * 1000)) fail(back, "Trop d'envois, réessayez plus tard.");
  const [{ data: offer }, rows] = await Promise.all([
    supabase.from("pfe_offers").select("title").eq("id", offerId).single(),
    loadRankedCandidates(supabase, offerId),
  ]);
  const accepted = rows.filter((r) => r.status === "accepted");
  if (!accepted.length) fail(back, "Aucun candidat admis : admettez d'abord des candidats.");
  // Idempotence : un double clic ou un renvoi ne duplique pas un même email dans les 10 minutes.
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { data: recent } = await createAdminClient().from("email_outbox").select("application_id, subject")
    .eq("offer_id", offerId).in("status", ["sent", "logged"]).gte("created_at", since);
  const already = new Set((recent ?? []).map((m) => `${m.application_id}|${m.subject}`));
  const { data: emails } = await supabase.from("profiles").select("id, email").in("id", accepted.map((r) => r.studentId));
  const emailOf = new Map((emails ?? []).map((e) => [e.id, e.email]));
  const admin = createAdminClient();
  let sent = 0;
  let logged = 0;
  const chosen: typeof accepted = [];
  for (const r of accepted) {
    const vars = {
      prenom: firstName(r.fullName), nom: r.fullName, offre: offer?.title ?? "", entreprise: company.name,
      score: r.score ? displayScore(r.score.total) : "", rang: String(r.rank),
    };
    const msg = { to: emailOf.get(r.studentId) ?? "", subject: renderSubject(parsed.data!.subject, vars), text: renderTemplate(parsed.data!.body, vars) };
    if (already.has(`${r.applicationId}|${msg.subject}`)) continue;
    chosen.push(r);
    const res = await sendEmail(msg);
    if (res.status === "sent") sent++;
    if (res.status === "logged") logged++;
    await admin.from("email_outbox").insert({
      offer_id: offerId, application_id: r.applicationId, to_email: msg.to || "(inconnu)", subject: msg.subject, body: msg.text,
      status: res.status, provider: res.provider, error: res.error ?? null, created_by: profile.id,
    });
  }
  await audit(profile.id, offerId, "offer.selection_email", { recipients: chosen.length, sent, logged });
  revalidatePath(back);
  redirect(`${back}?emailed=${chosen.length}&sent=${sent}`);
}

/* ------------------------------ Phase 9 : remplissage intelligent ------------------------------ */

/** Fiche de poste collée ou dictée -> brouillon d'offre (lecture seule, rien n'est enregistré). */
export async function extractOfferDraftAction(text: string): Promise<{ ok: true; draft: OfferDraft } | { ok: false; error: string }> {
  const { supabase, profile } = await assertCompany();
  const parsed = z.string().trim().min(20, "Texte trop court (20 caractères minimum).").max(20_000).safeParse(text);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  if (!checkRateLimit(`smartfill:${profile.id}`, 60, 60 * 60 * 1000)) return { ok: false, error: "Trop d'analyses, réessayez plus tard." };
  try {
    return { ok: true, draft: (await extractOfferDraft(parsed.data, await loadPrefillDictionary(supabase))).draft };
  } catch {
    return { ok: false, error: "Analyse impossible." };
  }
}

/* ------------------------------ Autocomplétion ------------------------------ */

export async function searchSkillsForCompany(q: string): Promise<{ skill_id: string; label: string }[]> {
  const { supabase } = await assertCompany();
  const parsed = z.string().trim().min(1).max(60).safeParse(q);
  if (!parsed.success) return [];
  const pattern = `%${parsed.data.replace(/[%_\\,()]/g, " ")}%`;
  const [a, b] = await Promise.all([
    supabase.from("skills").select("skill_id, label").eq("review_status", "validated").ilike("label", pattern).limit(10),
    supabase.from("skill_aliases").select("skill_id, skills!inner(label)").ilike("alias", pattern).limit(10),
  ]);
  const out = new Map<string, string>();
  for (const x of a.data ?? []) out.set(x.skill_id, x.label);
  for (const x of (b.data ?? []) as unknown as { skill_id: string; skills: { label: string } }[]) if (!out.has(x.skill_id)) out.set(x.skill_id, x.skills.label);
  return [...out].slice(0, 10).map(([skill_id, label]) => ({ skill_id, label }));
}