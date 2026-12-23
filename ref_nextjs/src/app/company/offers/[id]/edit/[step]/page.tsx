import Link from "next/link";
import { notFound } from "next/navigation";
import { loadOfferDefaults, requireCompany } from "@/lib/company/server";
import { loadSearchData } from "@/lib/profile/server";
import { loadOfferRules } from "@/lib/scoring/load";
import { criteriaPresence } from "@/lib/scoring/engine";
import { CATEGORY_LABELS } from "@/lib/certifications/labels";
import { POSITION_TYPE_LABELS, POSITION_TYPES } from "@/lib/profile/schemas";
import { SkillPicker } from "@/components/SkillPicker";
import { Stepper } from "@/components/ui";
import { AddableList } from "@/components/AddableList";
import { saveOfferStep2, saveOfferStep3, saveOfferStep4, searchSkillsForCompany } from "@/app/company/actions";
import { OfferStep1Form } from "../../../OfferStep1Form";
import { WeightsForm } from "./WeightsForm";
import { DraftForm } from "@/components/DraftForm";
import { OfferSmartFill, SmartFillApplier } from "@/app/company/offers/SmartFill";
import { DRAFT_PREFIX } from "@/lib/draft";

export const dynamic = "force-dynamic";

const STEPS = ["Offre", "Certifications", "Expériences", "Projets", "Pondérations"];
const SIGNAL_LABELS = { public_link: "Lien public", active_repo: "Dépôt actif", role_specified: "Rôle précisé" } as const;
const num = "input w-20 py-1.5";
const Btn = () => <button className="btn btn-primary">Enregistrer et continuer →</button>;

export default async function EditOfferPage({
  params, searchParams,
}: { params: Promise<{ id: string; step: string }>; searchParams: Promise<{ error?: string; field?: string }> }) {
  const { id, step: raw } = await params;
  const step = Number(raw);
  if (!Number.isInteger(step) || step < 1 || step > 5) notFound();
  const { supabase, company } = await requireCompany(`/company/offers/${id}/edit/${step}`);
  const { error, field } = await searchParams;
  const { data: offer } = await supabase.from("pfe_offers").select("*").eq("id", id).eq("company_id", company!.id).maybeSingle();
  if (!offer) notFound();

  const [rules, defaults, cfg, tasks, missions] = await Promise.all([
    loadOfferRules(supabase, id),
    loadOfferDefaults(supabase),
    supabase.from("app_config").select("key, value").in("key", ["cities", "sectors"]),
    supabase.from("task_taxonomy").select("task_id, label_fr").order("label_fr"),
    supabase.from("mission_taxonomy").select("mission_id, label_fr").order("label_fr"),
  ]);
  const conf = Object.fromEntries((cfg.data ?? []).map((r) => [r.key, r.value as string[]]));
  const hidden = <input type="hidden" name="offer_id" value={id} />;

  let body: React.ReactNode = null;
  if (step === 1) body = <><OfferSmartFill offerId={id} /><OfferStep1Form offer={offer} cities={conf.cities ?? []} errorField={field} errorMessage={error} /></>;

  if (step === 2) {
    const cr = rules.certifications;
    const isNew = !cr.categories.length && !(await supabase.from("offer_cert_settings").select("offer_id").eq("offer_id", id).maybeSingle()).data;
    const preselected = isNew && offer.domain_category_id ? [offer.domain_category_id] : cr.categories;
    body = (
      <DraftForm draftKey={`offer:${id}:2`} action={saveOfferStep2} errorField={field} errorMessage={error} className="space-y-4 card">
        {hidden}
        <p className="text-sm text-slate-600">Cochez les catégories utiles et réglez les points par niveau (niveau 1 = émetteurs de référence).</p>
        <table className="table">
          <thead><tr className="text-left"><th>Catégorie</th><th>Niveau 1</th><th>Niveau 2</th><th>Niveau 3</th></tr></thead>
          <tbody>
            {Object.entries(CATEGORY_LABELS).map(([cat, label]) => (
              <tr key={cat} className="border-t">
                <td className="py-1">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" name="categories" value={cat} defaultChecked={preselected.includes(cat)} /> {label}
                  </label>
                </td>
                {([1, 2, 3] as const).map((t) => (
                  <td key={t}>
                    <input name={`points_${cat}_${t}`} type="number" min={0} max={100} step="0.5" className={num}
                      defaultValue={cr.tierPoints[cat]?.[t] ?? defaults.tierPoints[String(t) as "1"]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap gap-4 text-sm">
          <label>Plafond de points <input name="cap_points" type="number" min={1} step="0.5" defaultValue={cr.capPoints || defaults.cert.cap_points} className={num} /></label>
          <label>Certifications comptées par catégorie <input name="max_certs_per_category" type="number" min={1} defaultValue={isNew ? defaults.cert.max_certs_per_category : cr.maxPerCategory} className={num} /></label>
          <label>Facteur si expirée <input name="expired_factor" type="number" min={0} max={1} step="0.05" defaultValue={isNew ? defaults.cert.expired_factor : cr.expiredFactor} className={num} /></label>
        </div>
        <Btn />
      </DraftForm>
    );
  }

  if (step === 3) {
    const er = rules.experiences;
    const mp = er.missions[0]?.points ?? defaults.experience.mission;
    const pt = new Map(er.positionTypes.map((x) => [x.value, x.points]));
    const sec = new Map(er.sectors.map((x) => [x.value, x.points]));
    const fresh = !er.duration && !er.missions.length && !pt.size && !sec.size;
    body = (
      <DraftForm draftKey={`offer:${id}:3`} action={saveOfferStep3} errorField={field} errorMessage={error} className="space-y-5 card text-sm">
        {hidden}
        <fieldset className="space-y-2">
          <legend className="section-title mb-2">Durée</legend>
          <label className="flex items-center gap-2"><input type="checkbox" name="use_duration" defaultChecked={fresh || Boolean(er.duration)} /> Valoriser la durée d&apos;expérience pertinente</label>
          <div className="flex flex-wrap gap-4">
            <label>Plus de 2 ans <input name="duration_over_24m" type="number" min={0} className={num} defaultValue={er.duration?.over24 ?? defaults.experience.over_24m} /></label>
            <label>1 à 2 ans <input name="duration_12_24m" type="number" min={0} className={num} defaultValue={er.duration?.from12to24 ?? defaults.experience["12_24m"]} /></label>
            <label>Moins d&apos;1 an <input name="duration_under_12m" type="number" min={0} className={num} defaultValue={er.duration?.under12 ?? defaults.experience.under_12m} /></label>
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="section-title mb-2">Missions attendues · <input name="mission_points" type="number" min={0} className={num} defaultValue={mp} /> pts par mission</legend>
          <AddableList name="missions" options={(missions.data ?? []).map((m) => ({ value: m.mission_id, label: m.label_fr }))} initial={er.missions.map((x) => x.mission_id)} draftKey={`offer:${id}:3`} />
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="section-title mb-2">Type de poste (points si correspondance)</legend>
          <div className="grid gap-1 sm:grid-cols-3">
            {POSITION_TYPES.map((t) => (
              <label key={t} className="flex items-center gap-2">
                <input type="checkbox" name="position_types" value={t} defaultChecked={pt.has(t)} /> {POSITION_TYPE_LABELS[t]}
                <input name={`pt_${t}`} type="number" min={0} className={num} defaultValue={pt.get(t) ?? defaults.experience.position_type} />
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="section-title mb-2">Secteur (points si correspondance)</legend>
          <div className="grid gap-1 sm:grid-cols-3">
            {(conf.sectors ?? []).map((sct: string) => (
              <label key={sct} className="flex items-center gap-2">
                <input type="checkbox" name="sectors" value={sct} defaultChecked={sec.has(sct)} /> {sct}
                <input name={`sector_${sct}`} type="number" min={0} className={num} defaultValue={sec.get(sct) ?? defaults.experience.sector} />
              </label>
            ))}
          </div>
        </fieldset>
        <Btn />
      </DraftForm>
    );
  }

  if (step === 4) {
    const pr = rules.projects;
    const ids = [...pr.requiredTools, ...pr.desiredTools].map((x) => x.skill_id);
    const { data: skills } = ids.length ? await supabase.from("skills").select("skill_id, label").in("skill_id", ids) : { data: [] };
    const label = new Map((skills ?? []).map((x) => [x.skill_id, x.label]));
    const toSkill = (x: { skill_id: string }) => ({ skill_id: x.skill_id, label: label.get(x.skill_id) ?? x.skill_id });
    const skillOptions = (await loadSearchData(supabase)).skills;
    body = (
      <DraftForm draftKey={`offer:${id}:4`} action={saveOfferStep4} errorField={field} errorMessage={error} className="space-y-5 card text-sm">
        {hidden}
        <fieldset className="space-y-2">
          <legend className="section-title mb-2">Outils indispensables · <input name="points_required" type="number" min={0} className={num} defaultValue={pr.requiredTools[0]?.points ?? defaults.project.required_tool} /> pts chacun</legend>
          <SkillPicker name="required_tools" persistKey={`${DRAFT_PREFIX}offer:${id}:4:required_tools`} initial={pr.requiredTools.map(toSkill)} options={skillOptions} search={searchSkillsForCompany} placeholder="ex. Python, SQL" />
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="section-title mb-2">Outils souhaitables · <input name="points_desired" type="number" min={0} className={num} defaultValue={pr.desiredTools[0]?.points ?? defaults.project.desired_tool} /> pt chacun</legend>
          <SkillPicker name="desired_tools" persistKey={`${DRAFT_PREFIX}offer:${id}:4:desired_tools`} initial={pr.desiredTools.map(toSkill)} options={skillOptions} search={searchSkillsForCompany} placeholder="ex. Docker, Airflow" />
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="section-title mb-2">Tâches réalisées · <input name="points_task" type="number" min={0} className={num} defaultValue={pr.tasks[0]?.points ?? defaults.project.task} /> pts chacune</legend>
          <AddableList name="tasks" options={(tasks.data ?? []).map((t) => ({ value: t.task_id, label: t.label_fr }))} initial={pr.tasks.map((x) => x.task_id)} draftKey={`offer:${id}:4`} placeholder="Ajouter une tâche attendue..." />
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="section-title mb-2">Signaux de fiabilité · <input name="points_signal" type="number" min={0} className={num} defaultValue={pr.reliability[0]?.points ?? defaults.project.reliability_signal} /> pt chacun</legend>
          <div className="flex flex-wrap gap-4">
            {(Object.keys(SIGNAL_LABELS) as (keyof typeof SIGNAL_LABELS)[]).map((k) => (
              <label key={k} className="flex items-center gap-2">
                <input type="checkbox" name="signals" value={k} defaultChecked={pr.reliability.some((x) => x.signal === k)} /> {SIGNAL_LABELS[k]}
              </label>
            ))}
          </div>
        </fieldset>
        <Btn />
      </DraftForm>
    );
  }

  if (step === 5) {
    const has = criteriaPresence(rules);
    const w = rules.weights;
    const saved = w.projects + w.certifications + w.experiences === 100;
    const initial = saved ? w : {
      projects: has.projects ? defaults.weights.projects : 0,
      certifications: has.certifications ? defaults.weights.certifications : 0,
      experiences: has.experiences ? defaults.weights.experiences : 0,
    };
    body = <WeightsForm offerId={id} initial={initial} has={has} errorField={field} errorMessage={error} />;
  }

  return (
    <div className="space-y-4">
      <div><p className="eyebrow">Assistant de création · étape {step} sur 5</p><h1 className="page-title">{offer.title}</h1></div>
      <div className="flex flex-wrap items-center gap-3"><Stepper steps={STEPS} current={step} href={(n) => `/company/offers/${id}/edit/${n}`} /><Link href={`/company/offers/${id}`} className="btn btn-ghost btn-sm">Résumé</Link></div>
      {error && <p role="alert" className="alert alert-error">{error}</p>}
      {step > 1 && <SmartFillApplier offerId={id} step={step} />}
      {body}
    </div>
  );
}