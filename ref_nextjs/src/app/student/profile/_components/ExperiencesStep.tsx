"use client";

import { DraftForm } from "@/components/DraftForm";
import { useActionState } from "react";
import { deleteExperience, saveExperience, type ActionState } from "../actions";
import { AddableList } from "@/components/AddableList";
import { SearchableSelect } from "@/components/SearchableSelect";
import { Field, inputCls, StateMessage, SubmitButton } from "@/components/FormBits";
import { POSITION_TYPE_LABELS, POSITION_TYPES } from "@/lib/profile/schemas";
import { durationMonths } from "@/lib/profile/completeness";
import type { ExperienceRow } from "@/lib/profile/server";
import { ActionDrawer, useCloseOnSuccess } from "@/components/ui/ActionDrawer";
import { ChipRadio, FormSteps } from "@/components/ui/FormSteps";
import { useDraftGaps } from "@/components/useDraftGaps";

type Option = { id: string; label: string };
export type Opt = { value: string; label: string; hint?: string | null };

function ExperienceForm({ exp, sectors, missions, submitLabel, companies }: {
  companies: Opt[]; exp?: ExperienceRow; sectors: string[]; missions: Option[]; submitLabel: string;
}) {
  const draftKey = `profile:exp:${exp?.id ?? "new"}`;
  const gap = useDraftGaps(draftKey);
  const [state, action] = useActionState<ActionState, FormData>(saveExperience, null);
  useCloseOnSuccess(state);
  const err = state?.fieldErrors ?? {};
  return (
    <DraftForm draftKey={draftKey} action={action} state={state} className="space-y-3">
      {exp && <input type="hidden" name="id" value={exp.id} />}
      <FormSteps
        errors={state?.fieldErrors}
        submit={<div className="flex items-center gap-3"><StateMessage state={state} /><SubmitButton>{submitLabel}</SubmitButton></div>}
        steps={[
          {
            title: "Poste", fields: ["company_name", "sector", "position", "position_type"],
            content: (
              <>
                <Field label="Entreprise *" name="company_name" error={err.company_name} incomplete={gap("company_name")}>
                  <SearchableSelect name="company_name" options={companies} defaultValue={exp?.company_name ?? ""} allowFree
                    draftKey={draftKey} invalid={Boolean(err.company_name)} placeholder="ex. OCP, Capgemini, Attijariwafa bank" />
                </Field>
                <Field label="Poste" name="position" error={err.position} incomplete={gap("position")}>
                  <input id="position" name="position" placeholder="ex. Stagiaire data engineer" defaultValue={exp?.position ?? ""} className={inputCls} />
                </Field>
                <Field label="Type" error={err.position_type} incomplete={gap("position_type")}>
                  <ChipRadio name="position_type" options={POSITION_TYPES.map((t) => ({ value: t, label: POSITION_TYPE_LABELS[t] }))} defaultValue={exp?.position_type} />
                </Field>
                <Field label="Secteur" name="sector" error={err.sector}>
                  <SearchableSelect name="sector" options={sectors.map((s) => ({ value: s, label: s }))} defaultValue={exp?.sector ?? ""} draftKey={draftKey} placeholder="Choisir un secteur" />
                </Field>
              </>
            ),
          },
          {
            title: "Dates & missions", fields: ["start_date", "end_date", "missions"],
            content: (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Début" name="start_date" error={err.start_date} incomplete={gap("start_date")}>
                    <input id="start_date" name="start_date" type="date" defaultValue={exp?.start_date ?? ""} className={inputCls} />
                  </Field>
                  <Field label="Fin (vide si en cours)" name="end_date" error={err.end_date}>
                    <input id="end_date" name="end_date" type="date" defaultValue={exp?.end_date ?? ""} className={inputCls} />
                  </Field>
                </div>
                <Field label="Missions principales" error={err.missions} incomplete={gap("missions")}>
                  <AddableList name="missions" options={missions.map((m) => ({ value: m.id, label: m.label }))} initial={exp?.missions ?? []} draftKey={draftKey} />
                </Field>
              </>
            ),
          },
        ]}
      />
    </DraftForm>
  );
}

export function AddExperienceButton({ sectors, missions, companies, defaultOpen, className }: {
  companies: Opt[]; sectors: string[]; missions: Option[]; defaultOpen?: boolean; className?: string;
}) {
  return (
    <ActionDrawer label="+ Ajouter une expérience" title="Ajouter une expérience" defaultOpen={defaultOpen} clearParam="add" triggerClassName={className}>
      <ExperienceForm sectors={sectors} missions={missions} companies={companies} submitLabel="Ajouter l'expérience" />
    </ActionDrawer>
  );
}

export function ExperiencesList({ experiences, sectors, missions, companies }: {
  companies: Opt[]; experiences: ExperienceRow[]; sectors: string[]; missions: Option[];
}) {
  const missionLabel = Object.fromEntries(missions.map((m) => [m.id, m.label]));
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {experiences.map((e) => {
        const months = durationMonths(e.start_date, e.end_date);
        const ms = e.missions ?? [];
        return (
          <li key={e.id} className="card space-y-2 p-4" data-testid="experience">
            <div className="min-w-0">
              <h3 className="truncate font-semibold text-slate-900">{e.position ?? "Poste"} · {e.company_name}</h3>
              <p className="text-xs text-slate-500">
                {[e.position_type ? POSITION_TYPE_LABELS[e.position_type as keyof typeof POSITION_TYPE_LABELS] : null, months !== null ? `${months} mois` : null].filter(Boolean).join(" · ")}
              </p>
            </div>
            {ms.length > 0 && (
              <ul className="flex flex-wrap gap-1 text-xs">
                {ms.slice(0, 3).map((m) => <li key={m} className="badge badge-slate">{missionLabel[m] ?? m}</li>)}
                {ms.length > 3 && <li className="badge badge-slate">+{ms.length - 3}</li>}
              </ul>
            )}
            <div className="flex items-center gap-1">
              <ActionDrawer label="Modifier" title="Modifier l'expérience" triggerClassName="btn btn-secondary btn-sm">
                <ExperienceForm exp={e} sectors={sectors} missions={missions} companies={companies} submitLabel="Enregistrer" />
              </ActionDrawer>
              <form action={deleteExperience} className="ml-auto">
                <input type="hidden" name="id" value={e.id} />
                <button className="btn btn-ghost btn-sm text-red-700 hover:bg-red-50 hover:text-red-800">Supprimer</button>
              </form>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
