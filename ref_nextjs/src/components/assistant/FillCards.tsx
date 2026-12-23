"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveProject } from "@/app/student/profile/actions";
import { applyOfferDraft } from "@/app/company/offers/SmartFill";
import { dispatchDraft } from "@/components/DraftForm";
import { dispatchSkills } from "@/components/SkillPicker";
import { DRAFT_PREFIX } from "@/lib/draft";
import type { ProfileFill, ProfileFillProject } from "@/lib/prefill/chat";
import type { OfferDraft } from "@/lib/prefill/offer";
import { setDraftGaps } from "@/components/useDraftGaps";
import { certificationGaps } from "@/lib/prefill/cv-merge";

type Lang = "fr" | "en";
const PROJECT_DRAFT = "profile:project:new";

/** Formulaire « nouveau projet » pré-rempli (brouillon local), ouvert ensuite dans le tiroir du profil. */
function prefillProject(p: ProfileFillProject, labels: Map<string, string>) {
  dispatchDraft(PROJECT_DRAFT, Object.fromEntries(Object.entries({
    name: p.name, description: p.description, source_url: p.source_url, demo_url: p.demo_url, declared_tasks: p.tasks,
  }).filter(([, v]) => v != null && (!Array.isArray(v) || v.length)) as [string, string | string[]][]));
  dispatchSkills(`${DRAFT_PREFIX}${PROJECT_DRAFT}:declared_skills`, p.skills.map((s) => ({ skill_id: s, label: labels.get(s) ?? s })));
}

function ProjectRow({ p, labels, lang }: { p: ProfileFillProject; labels: Map<string, string>; lang: Lang }) {
  const router = useRouter();
  const [name, setName] = useState(p.name);
  const [state, setState] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const en = lang === "en";
  const save = () => start(async () => {
    // Enregistrement par l'action habituelle (session et RLS de l'étudiant, validation zod) : jamais par l'assistant.
    const fd = new FormData();
    fd.set("name", name.trim());
    if (p.description) fd.set("description", p.description);
    if (p.source_url) fd.set("source_url", p.source_url);
    if (p.demo_url) fd.set("demo_url", p.demo_url);
    for (const s of p.skills) fd.append("declared_skills", s);
    for (const t of p.tasks) fd.append("declared_tasks", t);
    const r = await saveProject(null, fd);
    if (r?.ok) {
      setState({ ok: true, text: en ? "Project added to your profile." : "Projet ajouté à ton profil." });
      router.refresh();
    } else {
      const msg = r?.fieldErrors ? Object.values(r.fieldErrors)[0] : r?.message;
      setState({ ok: false, text: msg ?? (en ? "Could not save: check the form." : "Enregistrement impossible : vérifie le formulaire.") });
    }
  });
  const review = () => { prefillProject({ ...p, name: name.trim() || p.name }, labels); router.push("/student/profile?add=project"); };

  return (
    <li className="space-y-2 rounded-lg border border-slate-200 bg-white p-2.5">
      <label className="block text-xs font-medium text-slate-600">
        {en ? "Project name" : "Nom du projet"}
        <input className="input mt-1 py-1.5 text-sm" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} disabled={pending || state?.ok} />
      </label>
      {p.skills.length > 0 && (
        <div className="flex flex-wrap gap-1">{p.skills.map((s) => <span key={s} className="badge badge-slate">{labels.get(s) ?? s}</span>)}</div>
      )}
      {p.source_url && <p className="truncate text-xs text-emerald-700">{en ? "GitHub link (proof level 1)" : "Lien GitHub (preuve niveau 1)"} : {p.source_url}</p>}
      {state?.ok ? (
        <p role="status" className="text-xs font-medium text-emerald-700">✓ {state.text}</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="btn btn-primary btn-sm" disabled={pending || !name.trim()} onClick={save}>
            {pending ? (en ? "Saving..." : "Enregistrement...") : (en ? "Save to my profile" : "Enregistrer dans mon profil")}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={pending} onClick={review}>{en ? "Review first" : "Vérifier avant"}</button>
        </div>
      )}
      {state && !state.ok && <p role="alert" className="text-xs text-red-700">{state.text}</p>}
    </li>
  );
}

/** Carte sous la réponse de l'assistant : ce qui a été repéré, enregistrable en 1 clic. */
export function ProfileFillCard({ fill, lang }: { fill: ProfileFill; lang: Lang }) {
  const router = useRouter();
  const en = lang === "en";
  const labels = new Map(fill.skills.map((s) => [s.skill_id, s.label]));
  // Compétences sans projet : rattachées à un nouveau projet (dans PFE-MATCH, une compétence se prouve par un projet).
  const projects: ProfileFillProject[] = fill.projects.length ? fill.projects : fill.skills.length
    ? [{ name: en ? `${fill.skills.slice(0, 3).map((s) => s.label).join(" / ")} project` : `Projet ${fill.skills.slice(0, 3).map((s) => s.label).join(" / ")}`, description: null, source_url: null, demo_url: null, skills: fill.skills.map((s) => s.skill_id), tasks: [] }]
    : [];
  const addCert = (name: string, inCatalog = true) => {
    dispatchDraft("profile:cert:new", { raw_name: name });
    setDraftGaps("profile:cert:new", certificationGaps(inCatalog));
    router.push("/student/profile?add=certification");
  };
  const others = fill.otherCertifications ?? [];

  return (
    <div className="space-y-2 rounded-xl border border-brand-100 bg-brand-50/50 p-3" data-testid="profile-fill">
      <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">{en ? "Fill my profile" : "Remplir mon profil"}</p>
      {projects.length > 0 && (
        <>
          {!fill.projects.length && <p className="text-xs text-slate-600">{en ? "Skills count when attached to a project: name it and save." : "Une compétence compte quand elle est rattachée à un projet : nomme-le puis enregistre."}</p>}
          <ul className="space-y-2">{projects.map((p, i) => <ProjectRow key={`${p.name}-${i}`} p={p} labels={labels} lang={lang} />)}</ul>
        </>
      )}
      {(fill.certifications.length > 0 || others.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {fill.certifications.map((c) => (
            <button key={c.cert_id} type="button" className="btn btn-secondary btn-sm" onClick={() => addCert(c.name)}>+ {c.name}</button>
          ))}
          {others.map((n) => (
            <button key={`o:${n}`} type="button" className="btn btn-secondary btn-sm" title="Hors catalogue : organisme, date et identifiant à préciser" onClick={() => addCert(n, false)}>
              + {n} <span className="text-[11px] text-amber-700">incomplet</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Recruteur : description écrite ou dictée dans le chat -> nouvelle offre pré-remplie. */
export function OfferFillCard({ draft, lang }: { draft: OfferDraft; lang: Lang }) {
  const router = useRouter();
  const en = lang === "en";
  const open = () => { applyOfferDraft(null, draft); router.push("/company/offers/new"); };
  return (
    <div className="rounded-xl border border-brand-100 bg-brand-50/50 p-3" data-testid="offer-fill">
      <button type="button" className="btn btn-primary btn-sm" onClick={open}>{en ? "Open the pre-filled offer" : "Ouvrir l'offre pré-remplie"}</button>
    </div>
  );
}
