import { saveOfferStep1 } from "../actions";
import { DraftForm } from "@/components/DraftForm";
import { SearchableSelect } from "@/components/SearchableSelect";
import { DeadlineInput } from "@/components/DeadlineInput";
import { CATEGORY_LABELS } from "@/lib/certifications/labels";
import { OfferImageField } from "./OfferImageField";

type Offer = {
  id: string; title: string; city: string | null; duration_months: number | null; start_date: string | null;
  description: string | null; domain_category_id: string | null; positions: number | null; profile_mode?: string | null; deadline_at?: string | null; logo_url?: string | null; image_url?: string | null;
};

const STRATEGIES = [
  { v: "standard", t: "Standard (pondération directe)", d: "Le score est la somme pondérée des trois catégories." },
  { v: "balanced", t: "Polyvalent / Équilibré", d: "Pénalise les gros écarts entre critères : à moyenne égale, le profil régulier passe devant." },
  { v: "specialist", t: "Spécialiste / Profil de pointe", d: "Valorise l'excellence prouvée sur le critère au poids le plus élevé, même si d'autres axes sont plus faibles." },
];

const input = "input";

export function OfferStep1Form({ offer, cities, defaultCity, errorField, errorMessage }: {
  offer?: Offer; cities: string[]; defaultCity?: string | null; errorField?: string | null; errorMessage?: string | null;
}) {
  return (
    <DraftForm draftKey={`offer:${offer?.id ?? "new"}:1`} action={saveOfferStep1} errorField={errorField} errorMessage={errorMessage} className="space-y-3 card">
      {offer && <input type="hidden" name="id" value={offer.id} />}
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Titre *</span>
        <input name="title" required minLength={3} defaultValue={offer?.title} placeholder="Data Engineer junior (PFE)" className={input} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="block font-medium">Ville</span>
          <SearchableSelect name="city" options={cities.map((c) => ({ value: c, label: c }))} defaultValue={offer?.city ?? defaultCity ?? ""} draftKey={`offer:${offer?.id ?? "new"}:1`} placeholder="Choisir une ville" />
        </label>
        <label className="space-y-1 text-sm">
          <span className="block font-medium">Domaine principal</span>
          <SearchableSelect name="domain_category_id" options={Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label }))} defaultValue={offer?.domain_category_id ?? ""} draftKey={`offer:${offer?.id ?? "new"}:1`} placeholder="Choisir un domaine" />
        </label>
        <label className="space-y-1 text-sm">
          <span className="block font-medium">Durée (mois)</span>
          <input name="duration_months" type="number" min={1} max={12} defaultValue={offer?.duration_months ?? 6} className={input} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="block font-medium">Date de début souhaitée</span>
          <input name="start_date" type="date" defaultValue={offer?.start_date ?? ""} className={input} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="block font-medium">Nombre de postes</span>
          <input name="positions" type="number" min={1} max={100} defaultValue={offer?.positions ?? 1} className={input} />
        </label>
      </div>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Description</span>
        <textarea name="description" rows={6} defaultValue={offer?.description ?? ""} className={input} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="block font-medium">Date limite de candidature</span>
          <DeadlineInput name="deadline_at" defaultIso={offer?.deadline_at} draftKey={`offer:${offer?.id ?? "new"}:1`} />
          <span className="block text-xs text-slate-500">Facultative. Après cette date, plus aucune candidature n&apos;est acceptée.</span>
        </label>
        <label className="space-y-1 text-sm">
          <span className="block font-medium">Logo spécifique à l&apos;offre (URL https)</span>
          <input name="logo_url" type="url" defaultValue={offer?.logo_url ?? ""} placeholder="Sinon, logo de l'entreprise" className={input} />
        </label>
      </div>
      <OfferImageField defaultUrl={offer?.image_url} />
      <fieldset className="space-y-2">
        <legend className="label mb-1">Stratégie de profil recherché</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {STRATEGIES.map((s) => (
            <label key={s.v} className="card card-hover flex cursor-pointer gap-2 p-3 text-sm has-[:checked]:border-brand-500 has-[:checked]:ring-2 has-[:checked]:ring-brand-500/20">
              <input type="radio" name="profile_mode" value={s.v} defaultChecked={(offer?.profile_mode ?? "standard") === s.v} className="mt-1" />
              <span><span className="block font-medium text-slate-900">{s.t}</span><span className="text-xs text-slate-500">{s.d}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      <button className="btn btn-primary">Enregistrer et continuer</button>
    </DraftForm>
  );
}