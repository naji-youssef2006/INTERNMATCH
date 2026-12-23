"use client";

import { DraftForm } from "@/components/DraftForm";
import { DRAFT_PREFIX } from "@/lib/draft";
import { useActionState, useMemo, useState } from "react";
import { saveStep1, type ActionState } from "../actions";
import { Field, inputCls, StateMessage, SubmitButton } from "@/components/FormBits";
import { compareInstitutions, visibleTypes } from "@/lib/profile/institutions";
import { SearchableSelect } from "@/components/SearchableSelect";
import { useCloseOnSuccess } from "@/components/ui/ActionDrawer";
import { useDraftGaps } from "@/components/useDraftGaps";

type Institution = {
  etablissement_id: string; nom: string; abreviation: string | null; ville: string | null;
  type: string; pertinence_it: string | null;
};

export function Step1Form({
  defaults, cities, studyLevels, institutions, defaultInstitutionTypes,
}: {
  defaults: Record<string, string>;
  cities: string[];
  studyLevels: string[];
  institutions: Institution[];
  defaultInstitutionTypes: string[];
}) {
  const [state, action] = useActionState<ActionState, FormData>(saveStep1, null);
  const [level, setLevel] = useState(defaults.study_level);
  const [institutionId, setInstitutionId] = useState(defaults.institution_id);
  const [freeText, setFreeText] = useState(defaults.institution_free_text);
  useCloseOnSuccess(state);
  const gap = useDraftGaps("profile:step1");
  const err = state?.fieldErrors ?? {};

  // Établissements visibles selon le niveau d'études, IT d'abord ; recherche par nom, sigle ou ville (sans accents).
  const options = useMemo(() => {
    const visible = visibleTypes(defaultInstitutionTypes, level);
    return institutions
      .filter((i) => visible(i.type) || i.etablissement_id === institutionId)
      .sort(compareInstitutions)
      .map((i) => ({ value: i.etablissement_id, label: i.abreviation ? `${i.abreviation} · ${i.nom}` : i.nom, hint: i.ville, keywords: i.nom }));
  }, [institutions, defaultInstitutionTypes, level, institutionId]);
  const toOpts = (xs: string[]) => xs.map((x) => ({ value: x, label: x }));

  return (
    <DraftForm draftKey={"profile:step1"} action={action} state={state} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nom complet *" name="full_name" error={err.full_name} incomplete={gap("full_name")}>
          <input id="full_name" name="full_name" required defaultValue={defaults.full_name} className={inputCls} />
        </Field>
        <Field label="Email *" name="email" error={err.email} incomplete={gap("email")}>
          <input id="email" name="email" type="email" required defaultValue={defaults.email} className={inputCls} />
        </Field>
        <Field label="Téléphone" name="phone" error={err.phone} incomplete={gap("phone")} hint="Format international, ex. +212600000000">
          <input id="phone" name="phone" defaultValue={defaults.phone} className={inputCls} />
        </Field>
        <Field label="Ville *" name="city" error={err.city} incomplete={gap("city")}>
          <SearchableSelect id="city" name="city" options={toOpts(cities)} defaultValue={defaults.city} draftKey="profile:step1" invalid={Boolean(err.city)} placeholder="Choisir une ville" />
        </Field>
        <Field label="Niveau d'études *" name="study_level" error={err.study_level} incomplete={gap("study_level")}>
          <SearchableSelect id="study_level" name="study_level" options={toOpts(studyLevels)} defaultValue={defaults.study_level} draftKey="profile:step1"
            invalid={Boolean(err.study_level)} placeholder="Choisir un niveau" onChange={(v) => setLevel(v)} />
        </Field>
        <Field label="Filière" name="field" error={err.field}>
          <input id="field" name="field" placeholder="ex. data science" defaultValue={defaults.field} className={inputCls} />
        </Field>
        <Field label="Année de diplôme prévue" name="graduation_year" error={err.graduation_year} incomplete={gap("graduation_year")}>
          <input id="graduation_year" name="graduation_year" type="number" min={2000} max={2100} defaultValue={defaults.graduation_year} className={inputCls} />
        </Field>
        <Field label="Compte GitHub" name="github_username" error={err.github_username}>
          <input id="github_username" name="github_username" defaultValue={defaults.github_username} className={inputCls} />
        </Field>
      </div>

      <Field label="Établissement *" name="institution_id" error={err.institution_id} incomplete={gap("institution_id")}>
        <SearchableSelect
          id="institution_id" name="institution_id" options={options} defaultValue={defaults.institution_id} draftKey="profile:step1"
          invalid={Boolean(err.institution_id)} placeholder="Rechercher (nom, sigle, ville)" ariaLabel="Rechercher un établissement"
          onChange={(v) => {
            setInstitutionId(v);
            if (v) setFreeText("");
          }}
        />
      </Field>
      <Field
        label="Établissement absent de la liste"
        name="institution_free_text"
        hint="Il sera vérifié par l'équipe PFE-MATCH."
      >
        <input
          id="institution_free_text"
          name="institution_free_text"
          value={freeText}
          disabled={Boolean(institutionId)}
          onChange={(e) => setFreeText(e.target.value)}
          className={inputCls}
        />
      </Field>

      <div className="flex items-center gap-4">
        <SubmitButton>Enregistrer</SubmitButton>
        <StateMessage state={state} />
      </div>
    </DraftForm>
  );
}