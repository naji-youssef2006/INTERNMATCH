"use client";

import { DraftForm } from "@/components/DraftForm";
import { DRAFT_PREFIX } from "@/lib/draft";
import { useActionState } from "react";
import { analyzeProject, deleteProject, saveProject, searchSkills, type ActionState } from "../actions";
import { AddableList } from "@/components/AddableList";
import { Field, inputCls, StateMessage, SubmitButton } from "@/components/FormBits";
import { PROJECT_KINDS } from "@/lib/profile/schemas";
import type { ProjectRow } from "@/lib/profile/server";
import { projectProofTier } from "@/lib/scoring/proof";
import { SkillPicker } from "@/components/SkillPicker";
import { ActionDrawer, useCloseOnSuccess } from "@/components/ui/ActionDrawer";
import { ChipRadio, FormSteps } from "@/components/ui/FormSteps";
import { InfoPopover } from "@/components/ui/InfoPopover";
import { useDraftGaps } from "@/components/useDraftGaps";

type Option = { id: string; label: string };
type SkillOpt = { skill_id: string; label: string };

const STATUS_LABELS: Record<string, string> = {
  unchecked: "non analysé",
  ok: "dépôt analysé",
  unreachable: "dépôt inaccessible",
  private: "dépôt privé",
};
export const TIER_BADGE: Record<number, string> = { 1: "badge-green", 2: "badge-blue", 3: "badge-amber", 4: "badge-slate" };

function ProjectForm({ project, tasks, labels, onDoneLabel, skillOptions }: {
  skillOptions?: SkillOpt[];
  project?: ProjectRow; tasks: Option[]; labels: Record<string, string>; onDoneLabel: string;
}) {
  const [state, action] = useActionState<ActionState, FormData>(saveProject, null);
  useCloseOnSuccess(state);
  const err = state?.fieldErrors ?? {};
  const key = `profile:project:${project?.id ?? "new"}`;
  const gap = useDraftGaps(key);
  return (
    <DraftForm draftKey={key} action={action} state={state} className="space-y-3">
      {project && <input type="hidden" name="id" value={project.id} />}
      <FormSteps
        errors={state?.fieldErrors}
        submit={<div className="flex items-center gap-3"><StateMessage state={state} /><SubmitButton>{onDoneLabel}</SubmitButton></div>}
        steps={[
          {
            title: "L'essentiel", fields: ["name", "kind", "description", "source_url"],
            content: (
              <>
                <Field label="Nom du projet *" name="name" error={err.name} incomplete={gap("name")}>
                  <input id="name" name="name" required defaultValue={project?.name} className={inputCls} placeholder="ex. Plateforme de réservation" />
                </Field>
                <Field label="Type de projet" error={err.kind}>
                  <ChipRadio name="kind" options={PROJECT_KINDS.map((k) => ({ value: k, label: k }))} defaultValue={project?.kind} />
                </Field>
                <Field label="Lien GitHub ou GitLab" name="source_url" error={err.source_url} incomplete={gap("source_url")}>
                  <input id="source_url" name="source_url" type="url" placeholder="https://github.com/utilisateur/projet" defaultValue={project?.source_url ?? ""} className={inputCls} />
                </Field>
                <Field label="Description courte" name="description" error={err.description} incomplete={gap("description")}>
                  <textarea id="description" name="description" rows={2} defaultValue={project?.description ?? ""} className={inputCls} />
                </Field>
              </>
            ),
          },
          {
            title: "Compétences & tâches", fields: ["declared_skills", "declared_tasks", "is_team_project", "role_text"],
            content: (
              <>
                <Field label="Outils utilisés" error={err.declared_skills} incomplete={gap("declared_skills")}>
                  <SkillPicker options={skillOptions} name="declared_skills" persistKey={`${DRAFT_PREFIX}${key}:declared_skills`} search={searchSkills}
                    initial={(project?.declared_skills ?? []).map((id) => ({ skill_id: id, label: labels[id] ?? id }))} />
                </Field>
                <Field label="Tâches réalisées" error={err.declared_tasks}>
                  <AddableList name="declared_tasks" options={tasks.map((t) => ({ value: t.id, label: t.label }))} initial={project?.declared_tasks ?? []}
                    draftKey={key} placeholder="Ajouter une tâche réalisée..." />
                </Field>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="is_team_project" defaultChecked={Boolean(project?.is_team_project)} />
                  Projet réalisé en équipe
                </label>
                <Field label="Ton rôle (obligatoire en équipe)" name="role_text" error={err.role_text}>
                  <input id="role_text" name="role_text" defaultValue={project?.role_text ?? ""} className={inputCls} />
                </Field>
              </>
            ),
          },
          {
            title: "Preuves", optional: true, fields: ["demo_url", "video_url", "architecture", "attestation_ref"],
            content: (
              <>
                <p className="flex items-center gap-2 text-sm text-slate-600">
                  Plus de preuves = plus de points.
                  <InfoPopover title="Niveaux de preuve">
                    Niveau 1 (100 %) : dépôt GitHub public analysé, démo déployée ou attestation. Niveau 2 (75 %) : vidéo + architecture.
                    Niveau 3 (45 %) : lien ou vidéo ou architecture seule. Niveau 4 (20 %) : simple déclaration. Le code privé est accepté.
                  </InfoPopover>
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Démo déployée (URL)" name="demo_url" error={err.demo_url}>
                    <input id="demo_url" name="demo_url" type="url" placeholder="https://mon-app.exemple.ma" defaultValue={project?.demo_url ?? ""} className={inputCls} />
                  </Field>
                  <Field label="Vidéo (URL)" name="video_url" error={err.video_url}>
                    <input id="video_url" name="video_url" type="url" placeholder="https://youtu.be/..." defaultValue={project?.video_url ?? ""} className={inputCls} />
                  </Field>
                </div>
                <Field label="Architecture technique" name="architecture" error={err.architecture} hint="80 caractères minimum pour le niveau 2.">
                  <textarea id="architecture" name="architecture" rows={3} defaultValue={project?.architecture ?? ""} className={inputCls} placeholder="Composants, flux de données, stack, hébergement" />
                </Field>
                <Field label="Attestation d'encadrant ou d'entreprise" name="attestation_ref" error={err.attestation_ref}>
                  <input id="attestation_ref" name="attestation_ref" defaultValue={project?.attestation_ref ?? ""} className={inputCls} placeholder="Lien ou référence vérifiable" />
                </Field>
              </>
            ),
          },
        ]}
      />
    </DraftForm>
  );
}

function AnalyzeButton({ id }: { id: string }) {
  const [state, action] = useActionState<ActionState, FormData>(analyzeProject, null);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="force" value="1" />
      <button className="btn btn-ghost btn-sm">Réanalyser</button>
      <StateMessage state={state} />
    </form>
  );
}

function ProjectCard({ p, tasks, labels, skillOptions }: { p: ProjectRow; tasks: Option[]; labels: Record<string, string>; skillOptions?: SkillOpt[] }) {
  const proven = new Map(p.project_evidence.map((e) => [e.skill_id, e]));
  const declaredOnly = (p.declared_skills ?? []).filter((s) => !proven.has(s));
  const taskLabel = Object.fromEntries(tasks.map((t) => [t.id, t.label]));
  const meta = (p.repo_meta ?? {}) as { error?: string; commits_count?: number; pushed_at?: string };
  const proof = projectProofTier(p);
  const skills = [...[...proven.keys()].map((s) => ({ s, ok: true })), ...declaredOnly.map((s) => ({ s, ok: false }))];

  return (
    <li className="card space-y-2 p-4" data-testid="project">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate font-semibold text-slate-900">{p.name}</h3>
          <p className="text-xs text-slate-500" data-testid="repo-status">
            {p.source_url ? STATUS_LABELS[p.repo_status ?? "unchecked"] : "sans lien"}
            {p.repo_status === "ok" && meta.commits_count ? ` · ${meta.commits_count} commit(s)` : ""}
            {meta.error ? ` · ${meta.error}` : ""}
          </p>
        </div>
        <span className={`badge shrink-0 ${TIER_BADGE[proof.tier]}`} data-testid="proof-tier" title={proof.reason}>
          Preuve {proof.tier} · {Math.round(proof.confidence * 100)} %
        </span>
      </div>
      <ul className="flex flex-wrap gap-1 text-xs">
        {skills.slice(0, 6).map(({ s, ok }) => (
          <li key={s} className={`badge ${ok ? "badge-green" : "badge-slate"}`} title={ok ? `prouvé : ${proven.get(s)?.signal_detail ?? ""}` : "déclaré"}>
            {ok ? "✓ " : ""}{labels[s] ?? s}
          </li>
        ))}
        {skills.length > 6 && <li className="badge badge-slate">+{skills.length - 6}</li>}
      </ul>
      <div className="flex flex-wrap items-center gap-1 pt-1">
        <ActionDrawer label="Modifier" title={`Modifier « ${p.name} »`} triggerClassName="btn btn-secondary btn-sm" size="lg">
          <ProjectForm project={p} tasks={tasks} labels={labels} skillOptions={skillOptions} onDoneLabel="Enregistrer" />
        </ActionDrawer>
        <ActionDrawer label="Détails" title={p.name} triggerClassName="btn btn-ghost btn-sm">
          <div className="space-y-3 text-sm">
            <p><span className={`badge ${TIER_BADGE[proof.tier]}`}>Preuve niveau {proof.tier}</span> <span className="text-slate-600">{proof.reason}</span></p>
            {p.description && <p className="text-slate-700">{p.description}</p>}
            {p.source_url && <a href={p.source_url} target="_blank" rel="noopener noreferrer nofollow" className="link break-all">{p.source_url}</a>}
            {meta.pushed_at && <p className="text-xs text-slate-500">Dernier push le {new Date(meta.pushed_at).toLocaleDateString("fr-MA")}</p>}
            <div>
              <p className="eyebrow mb-1">Compétences</p>
              <ul className="flex flex-wrap gap-1 text-xs">
                {[...proven.values()].map((e) => <li key={e.skill_id} className="badge badge-green">✓ {labels[e.skill_id] ?? e.skill_id} ({e.signal_detail})</li>)}
                {declaredOnly.map((s) => <li key={s} className="badge badge-slate">{labels[s] ?? s} (déclaré)</li>)}
                {!skills.length && <li className="text-slate-500">aucune</li>}
              </ul>
            </div>
            {(p.declared_tasks ?? []).length > 0 && (
              <div><p className="eyebrow mb-1">Tâches</p><p className="text-slate-700">{(p.declared_tasks ?? []).map((t) => taskLabel[t] ?? t).join(", ")}</p></div>
            )}
          </div>
        </ActionDrawer>
        {p.source_type === "github" && <AnalyzeButton id={p.id} />}
        <form action={deleteProject} className="ml-auto">
          <input type="hidden" name="id" value={p.id} />
          <button className="btn btn-ghost btn-sm text-red-700 hover:bg-red-50 hover:text-red-800" aria-label={`Supprimer ${p.name}`}>Supprimer</button>
        </form>
      </div>
    </li>
  );
}

export function AddProjectButton({ tasks, labels, skillOptions, defaultOpen, className }: {
  tasks: Option[]; labels: Record<string, string>; skillOptions?: SkillOpt[]; defaultOpen?: boolean; className?: string;
}) {
  return (
    <ActionDrawer label="+ Ajouter un projet" title="Ajouter un projet" description="3 étapes rapides. Un lien GitHub public donne la preuve niveau 1."
      size="lg" defaultOpen={defaultOpen} clearParam="add" triggerClassName={className}>
      <ProjectForm tasks={tasks} labels={labels} skillOptions={skillOptions} onDoneLabel="Ajouter le projet" />
    </ActionDrawer>
  );
}

export function ProjectsList({ projects, tasks, labels, skillOptions }: {
  skillOptions?: SkillOpt[]; projects: ProjectRow[]; tasks: Option[]; labels: Record<string, string>;
}) {
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {projects.map((p) => <ProjectCard key={p.id} p={p} tasks={tasks} labels={labels} skillOptions={skillOptions} />)}
    </ul>
  );
}
