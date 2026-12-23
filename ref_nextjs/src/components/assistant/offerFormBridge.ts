"use client";

/**
 * Pont entre l'Assistant RH et le formulaire d'offre ouvert : applique les actions typées au BROUILLON
 * (champs, outils, pondérations, étape). Rien n'est enregistré : le recruteur relit puis enregistre l'étape.
 */
import { dispatchDraft } from "@/components/DraftForm";
import { patchSkills } from "@/components/SkillPicker";
import { applyOfferDraft, SMARTFILL_STORE } from "@/app/company/offers/SmartFill";
import { DRAFT_PREFIX, parseDraft } from "@/lib/draft";
import { offerDraftSchema, type OfferDraft } from "@/lib/prefill/offer";
import { applyActionsToDraft, type OfferFormAction } from "@/lib/agent/offer-actions";

export type OfferFormContext = { offerId: string | null; step: number };
const EMPTY: OfferDraft = offerDraftSchema.parse({
  title: null, description: null, city: null, duration_months: null, positions: null, domain_category_id: null, profile_mode: "standard",
  required_tools: [], desired_tools: [], tasks: [], cert_categories: [], weights: { projects: 65, certifications: 0, experiences: 35 },
});

/** Formulaire d'offre ouvert d'après l'adresse (nouvelle offre = étape 1). */
export function offerFormContext(pathname: string | null | undefined): OfferFormContext | null {
  if (!pathname) return null;
  if (/^\/company\/offers\/new\/?$/.test(pathname)) return { offerId: null, step: 1 };
  const m = /^\/company\/offers\/([0-9a-f-]{36})\/edit\/([1-5])\/?$/.exec(pathname);
  return m ? { offerId: m[1], step: Number(m[2]) } : null;
}

function readSmartfill(): OfferDraft | null {
  try {
    const r = offerDraftSchema.safeParse(JSON.parse(localStorage.getItem(SMARTFILL_STORE) ?? "null"));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** Brouillon courant pour le conseil : suggestions mémorisées + saisies du formulaire de l'étape 1. */
export function currentOfferDraft(pathname: string): OfferDraft | null {
  const ctx = offerFormContext(pathname);
  const base = readSmartfill();
  const form = ctx ? parseDraft(localStorage.getItem(`${DRAFT_PREFIX}offer:${ctx.offerId ?? "new"}:1`)) : null;
  if (!base && !form) return null;
  const d = structuredClone(base ?? EMPTY);
  const s = (k: string) => (typeof form?.[k] === "string" && (form[k] as string).trim() ? (form[k] as string).trim() : null);
  d.title = s("title") ?? d.title;
  d.city = s("city") ?? d.city;
  d.description = s("description") ?? d.description;
  d.duration_months = Number(s("duration_months")) || d.duration_months;
  d.positions = Number(s("positions")) || d.positions;
  const r = offerDraftSchema.safeParse({ ...d, domain_category_id: s("domain_category_id") ?? d.domain_category_id });
  return r.success ? r.data : d;
}

/** Applique les actions ; renvoie l'adresse vers laquelle naviguer (étape, nouvelle offre) le cas échéant. */
export function applyOfferActions(actions: OfferFormAction[], pathname: string): { navigateTo: string | null } {
  const ctx = offerFormContext(pathname);
  const key = (step: number) => `offer:${ctx?.offerId ?? "new"}:${step}`;
  let navigateTo: string | null = null;

  // Mémoire des suggestions (étapes suivantes, SmartFillApplier) : toujours mise à jour.
  const next = applyActionsToDraft(readSmartfill() ?? (actions.some((a) => a.type === "fill") ? null : EMPTY), actions);
  if (next) localStorage.setItem(SMARTFILL_STORE, JSON.stringify(next));

  for (const a of actions) {
    if (a.type === "fill") {
      if (ctx?.step === 1) applyOfferDraft(ctx.offerId, a.draft);
      else if (!ctx) { applyOfferDraft(null, a.draft); navigateTo = "/company/offers/new"; }
    } else if (a.type === "set_field" && ctx?.step === 1) {
      dispatchDraft(key(1), { [a.field]: a.value });
    } else if ((a.type === "add_tools" || a.type === "remove_tools") && ctx?.step === 4 && ctx.offerId) {
      const req = `${DRAFT_PREFIX}${key(4)}:required_tools`;
      const opt = `${DRAFT_PREFIX}${key(4)}:desired_tools`;
      if (a.type === "remove_tools") {
        const ids = a.tools.map((t) => t.skill_id);
        patchSkills(req, { remove: ids });
        patchSkills(opt, { remove: ids });
      } else {
        patchSkills(a.kind === "required" ? req : opt, { add: a.tools });
        patchSkills(a.kind === "required" ? opt : req, { remove: a.tools.map((t) => t.skill_id) });
      }
    } else if (a.type === "set_weights" && ctx?.step === 5) {
      dispatchDraft(key(5), { w_projects: String(a.weights.projects), w_certifications: String(a.weights.certifications), w_experiences: String(a.weights.experiences) });
    } else if (a.type === "goto_step" && ctx?.offerId) {
      navigateTo = `/company/offers/${ctx.offerId}/edit/${a.step}`;
    }
  }
  return { navigateTo };
}
