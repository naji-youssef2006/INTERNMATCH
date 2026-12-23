import { loadReferenceData, loadSearchData, loadStudentData, requireStudent, skillLabels } from "@/lib/profile/server";
import { canApply, computeCompleteness, isStep1Complete } from "@/lib/profile/completeness";
import { projectProofTier, type ProofTier } from "@/lib/scoring/proof";
import { isVerificationEnabled } from "@/lib/env";
import { ActionDrawer } from "@/components/ui/ActionDrawer";
import { InfoPopover } from "@/components/ui/InfoPopover";
import { EmptyState } from "@/components/ui";
import { Step1Form } from "./_components/Step1Form";
import { AddProjectButton, ProjectsList, TIER_BADGE } from "./_components/ProjectsStep";
import { AddCertificationButton, CertificationsList } from "./_components/CertificationsStep";
import { AddExperienceButton, ExperiencesList } from "./_components/ExperiencesStep";
import { CvPrefill } from "./_components/CvPrefill";

export const dynamic = "force-dynamic";

const ADD = ["info", "project", "certification", "experience"] as const;
type Add = (typeof ADD)[number];

function Section({ title, count, action, children, testId }: { title: string; count?: number; action?: React.ReactNode; children: React.ReactNode; testId?: string }) {
  return (
    <section className="space-y-3" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title flex items-center gap-2">{title}{count != null && <span className="badge badge-slate">{count}</span>}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Profil étudiant : vue synthétique en cartes ; chaque formulaire s'ouvre dans un tiroir à la demande. */
export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ add?: string }> }) {
  const { add: raw } = await searchParams;
  const add: Add | null = (ADD as readonly string[]).includes(raw ?? "") ? (raw as Add) : null;
  const { profile, supabase } = await requireStudent("/student/profile");
  const [data, ref, search] = await Promise.all([loadStudentData(supabase, profile.id), loadReferenceData(supabase), loadSearchData(supabase)]);
  const labels = await skillLabels(supabase, data.projects.flatMap((p) => [...(p.declared_skills ?? []), ...p.project_evidence.map((e) => e.skill_id)]));

  const s = data.student ?? {};
  const input = {
    ...(data.profile ?? {}),
    institution_id: (s.institution_id as string | null) ?? null,
    institution_free_text: (s.institution_free_text as string | null) ?? null,
    study_level: (s.study_level as string | null) ?? null,
    projects: data.projects,
    certificationsCount: data.certificationsCount,
    experiencesCount: data.experiences.length,
  };
  const completeness = computeCompleteness(input);
  const step1 = isStep1Complete(input);
  const institution = ref.institutions.find((i) => i.etablissement_id === s.institution_id);
  const tasks = ref.tasks.map((t) => ({ id: t.task_id, label: t.label_fr }));
  const missions = ref.missions.map((m) => ({ id: m.mission_id, label: m.label_fr }));

  // Compétences : meilleur niveau de preuve observé sur l'ensemble des projets (preuve du dépôt = niveau 1).
  const best = new Map<string, ProofTier>();
  for (const p of data.projects) {
    const tier = projectProofTier(p).tier;
    for (const e of p.project_evidence) best.set(e.skill_id, 1);
    for (const id of p.declared_skills ?? []) if (!best.has(id) || best.get(id)! > tier) best.set(id, tier);
  }
  const skills = [...best.entries()].sort((a, b) => a[1] - b[1] || (labels[a[0]] ?? a[0]).localeCompare(labels[b[0]] ?? b[0]));
  const strong = skills.filter(([, t]) => t <= 2).length;

  const step1Form = (
    <Step1Form
      defaults={{
        full_name: data.profile?.full_name ?? profile.full_name,
        email: data.profile?.email ?? profile.email,
        phone: data.profile?.phone ?? "",
        city: data.profile?.city ?? "",
        institution_id: (s.institution_id as string) ?? "",
        institution_free_text: (s.institution_free_text as string) ?? "",
        study_level: (s.study_level as string) ?? "",
        field: (s.field as string) ?? "",
        graduation_year: s.graduation_year ? String(s.graduation_year) : "",
        github_username: (s.github_username as string) ?? "",
      }}
      cities={ref.cities}
      studyLevels={ref.studyLevels}
      institutions={ref.institutions}
      defaultInstitutionTypes={ref.defaultInstitutionTypes}
    />
  );

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 flex-1 space-y-2">
          <p className="eyebrow">Espace étudiant</p>
          <h1 className="page-title">Mon profil</h1>
          <div className="flex max-w-md items-center gap-3 text-sm">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200" aria-label={`Complétude ${completeness} %`}>
              <div className="h-2 rounded-full bg-emerald-500 transition-all" style={{ width: `${completeness}%` }} />
            </div>
            <span data-testid="completeness" className="tabular-nums">{completeness} %</span>
            <span className={`badge ${canApply(input) ? "badge-green" : "badge-amber"}`}>{canApply(input) ? "Prêt à postuler" : "Pas encore prêt"}</span>
            <InfoPopover title="Pour postuler">Termine tes informations et ajoute au moins un projet ou une certification.</InfoPopover>
          </div>
        </div>
        <ActionDrawer label="Importer mon CV" title="Pré-remplir depuis un CV ou une note vocale" triggerClassName="btn btn-secondary">
          <CvPrefill />
        </ActionDrawer>
      </div>

      <section className="card flex flex-wrap items-center justify-between gap-3 p-4" data-testid="profile-info">
        <div className="min-w-0">
          <p className="font-semibold text-slate-900">{data.profile?.full_name ?? profile.full_name}</p>
          <p className="truncate text-sm text-slate-500">
            {[s.study_level as string, s.field as string, institution ? (institution.abreviation ?? institution.nom) : (s.institution_free_text as string), data.profile?.city, s.graduation_year ? `promo ${s.graduation_year}` : null]
              .filter(Boolean).join(" · ") || "Informations à compléter"}
          </p>
          {s.github_username ? <p className="text-xs text-slate-500">GitHub : {String(s.github_username)}</p> : null}
        </div>
        <ActionDrawer label={step1 ? "Modifier" : "Compléter mes informations"} title="Mes informations" size="lg"
          triggerClassName={step1 ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm"} defaultOpen={add === "info"} clearParam="add">
          {step1Form}
        </ActionDrawer>
      </section>

      <Section title="Compétences" count={skills.length} testId="profile-skills"
        action={<span className="flex items-center gap-2 text-xs text-slate-500">{strong} prouvée(s) · {skills.length - strong} à renforcer
          <InfoPopover align="right" title="Niveaux de preuve">Vert = niveau 1 (dépôt analysé, démo, attestation). Bleu = niveau 2 (vidéo + architecture). Orange/gris = niveaux 3-4, déclaratifs : ajoute une preuve au projet pour gagner des points.</InfoPopover></span>}>
        {skills.length ? (
          <ul className="flex flex-wrap gap-1.5">
            {skills.map(([id, tier]) => <li key={id} className={`badge ${TIER_BADGE[tier]}`} title={`Preuve niveau ${tier}`}>{tier <= 2 ? "✓ " : ""}{labels[id] ?? id}</li>)}
          </ul>
        ) : <p className="muted">Tes compétences apparaissent ici dès que tu ajoutes un projet.</p>}
      </Section>

      <Section title="Projets" count={data.projects.length}
        action={<AddProjectButton tasks={tasks} labels={labels} skillOptions={search.skills} defaultOpen={add === "project"} />}>
        {data.projects.length
          ? <ProjectsList projects={data.projects} tasks={tasks} labels={labels} skillOptions={search.skills} />
          : <EmptyState title="Aucun projet" description="Un dépôt GitHub public compte comme preuve niveau 1." />}
      </Section>

      <Section title="Certifications" count={data.certifications.length}
        action={<AddCertificationButton catalog={search.certifications} verificationEnabled={isVerificationEnabled()} defaultOpen={add === "certification"} />}>
        {data.certifications.length ? <CertificationsList certifications={data.certifications} /> : <EmptyState title="Aucune certification" />}
      </Section>

      <Section title="Expériences" count={data.experiences.length}
        action={<AddExperienceButton sectors={ref.sectors} missions={missions} companies={search.companies} defaultOpen={add === "experience"} />}>
        {data.experiences.length
          ? <ExperiencesList experiences={data.experiences} sectors={ref.sectors} missions={missions} companies={search.companies} />
          : <EmptyState title="Aucune expérience" />}
      </Section>
    </div>
  );
}
