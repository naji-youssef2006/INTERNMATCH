"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { extractCvDraftAction } from "../actions";
import { dispatchDraft } from "@/components/DraftForm";
import { useCloseDrawer } from "@/components/ui/ActionDrawer";
import { dispatchSkills } from "@/components/SkillPicker";
import { VoiceInput } from "@/components/VoiceInput";
import { setDraftGaps } from "@/components/useDraftGaps";
import { DRAFT_PREFIX } from "@/lib/draft";
import { appendDictation } from "@/lib/voice";
import type { CvDraft } from "@/lib/prefill/cv";
import { certificationGaps, experienceGaps, gapText, identityGaps, mergeCvDrafts, projectGaps } from "@/lib/prefill/cv-merge";

const STORE = "pfe-cvdraft";

/** Petit indicateur sous un élément partiellement renseigné (infobulle : ce qui manque). */
function Incomplete({ gaps }: { gaps: string[] }) {
  if (!gaps.length) return null;
  return <span className="block text-[11px] font-medium text-amber-700" title={`À préciser : ${gapText(gaps)}`} data-testid="incomplete">incomplet</span>;
}

/**
 * « Importer mon CV » : PDF, texte ou dictée. Chaque analyse s'AJOUTE au brouillon (« j'ai aussi une certif ... »)
 * au lieu de l'écraser ; seul ce qui a été trouvé est rempli, les éléments partiels sont marqués « incomplet ».
 * Rien n'est enregistré sans validation de l'étudiant.
 */
export function CvPrefill() {
  const router = useRouter();
  const closeDrawer = useCloseDrawer();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<CvDraft | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    try { setDraft(JSON.parse(localStorage.getItem(STORE) ?? "null")); } catch { setDraft(null); }
  }, []);

  const analyze = () => start(async () => {
    const fd = new FormData();
    if (file) fd.set("file", file);
    fd.set("text", text);
    const r = await extractCvDraftAction(fd);
    if (!r.ok) return setError(r.error);
    setError(null);
    const prev = draft;
    const merged = mergeCvDrafts(prev, r.draft);
    const count = (d: CvDraft | null) => (d ? d.skills.length + d.projects.length + d.experiences.length + d.certifications.length + (d.other_certifications?.length ?? 0) : 0);
    const gained = count(merged) - count(prev);
    setAdded(prev ? (gained > 0 ? `${gained} élément(s) ajouté(s) au brouillon.` : "Rien de nouveau trouvé dans ce complément.") : null);
    setDraft(merged);
    localStorage.setItem(STORE, JSON.stringify(merged));
    // Informations personnelles : seules les valeurs trouvées sont proposées ; les autres sont signalées « incomplet ».
    const { identity: id, education: ed } = merged;
    dispatchDraft("profile:step1", Object.fromEntries(Object.entries({
      full_name: id.full_name, email: id.email, phone: id.phone, city: id.city, github_username: id.github_username,
      study_level: ed.study_level, field: ed.field, graduation_year: ed.graduation_year?.toString(),
      institution_id: ed.institution_id, institution_free_text: ed.institution_id ? null : ed.institution_name,
    }).filter(([, v]) => v != null) as [string, string][]));
    setDraftGaps("profile:step1", identityGaps(merged));
    // Champs vidés : la prochaine saisie est un complément (« j'ai aussi ... »), ajouté au brouillon.
    setText("");
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  });

  const go = (path: string) => { closeDrawer?.(); router.push(path); };
  const applyProject = (i: number) => {
    const p = draft!.projects[i];
    dispatchDraft("profile:project:new", Object.fromEntries(Object.entries({
      name: p.name, description: p.description, source_url: p.source_url, demo_url: p.demo_url, declared_tasks: p.tasks,
    }).filter(([, v]) => v != null) as [string, string | string[]][]));
    const label = new Map(draft!.skills.map((s) => [s.skill_id, s.label]));
    dispatchSkills(`${DRAFT_PREFIX}profile:project:new:declared_skills`, p.skills.map((s) => ({ skill_id: s, label: label.get(s) ?? s })));
    setDraftGaps("profile:project:new", projectGaps(p));
    go("/student/profile?add=project");
  };
  const applyExperience = (i: number) => {
    const e = draft!.experiences[i];
    dispatchDraft("profile:exp:new", Object.fromEntries(Object.entries({
      company_name: e.company_name === "À préciser" ? null : e.company_name, position: e.position, position_type: e.position_type,
      start_date: e.start_date, end_date: e.end_date, missions: e.missions,
    }).filter(([, v]) => v != null) as [string, string | string[]][]));
    setDraftGaps("profile:exp:new", experienceGaps(e));
    go("/student/profile?add=experience");
  };
  const applyCert = (name: string, inCatalog: boolean) => {
    dispatchDraft("profile:cert:new", { raw_name: name });
    setDraftGaps("profile:cert:new", certificationGaps(inCatalog));
    go("/student/profile?add=certification");
  };
  const clear = () => {
    localStorage.removeItem(STORE);
    setDraftGaps("profile:step1", []);
    setDraft(null);
    setAdded(null);
  };

  const others = draft?.other_certifications ?? [];
  const groups = draft ? [
    { t: "Projets", items: draft.projects.map((p, i) => ({ k: `p${i}`, label: p.name, gaps: projectGaps(p), go: () => applyProject(i) })) },
    { t: "Expériences", items: draft.experiences.map((e, i) => ({ k: `e${i}`, label: [e.position, e.company_name].filter(Boolean).join(" · "), gaps: experienceGaps(e), go: () => applyExperience(i) })) },
    {
      t: "Certifications", items: [
        ...draft.certifications.map((c) => ({ k: c.cert_id, label: c.name, gaps: certificationGaps(true), go: () => applyCert(c.name, true) })),
        ...others.map((n) => ({ k: `o:${n}`, label: n, gaps: certificationGaps(false), go: () => applyCert(n, false) })),
      ],
    },
  ] : [];
  const idGaps = draft ? identityGaps(draft) : [];

  return (
    <section className="space-y-3">
      <div className="space-y-3">
        <label className="block space-y-1">
          <span className="label">CV au format PDF</span>
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block text-sm" />
        </label>
        <textarea className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label="Texte ou complément"
          placeholder={draft ? "Ajoute un complément : « j'ai aussi une certif AZ-900 », un projet, un outil..." : "Ou décris ton parcours : formation, stages, projets, technologies, certifications..."} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <VoiceInput onText={(t) => setText((v) => appendDictation(v, t))} />
          <button type="button" className="btn btn-brand btn-sm" disabled={pending || (!file && text.trim().length < 6)} onClick={analyze}>
            {pending ? "Analyse..." : draft ? "Ajouter au brouillon" : "Analyser"}
          </button>
        </div>
        <p className="text-xs text-slate-500">Brouillon uniquement : rien n&apos;est enregistré sans ta validation.</p>
        {error && <p role="alert" className="alert alert-error">{error}</p>}
        {added && <p role="status" className="text-xs font-medium text-emerald-700">{added}</p>}
      </div>
      {draft && (
        <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-sm" data-testid="cv-summary">
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <span className="eyebrow block">Identité</span>
              {[draft.identity.full_name, draft.identity.email, draft.identity.phone, draft.identity.city].filter(Boolean).join(" · ") || "—"}
              <Incomplete gaps={idGaps.filter((g) => ["full_name", "email", "phone", "city"].includes(g))} />
            </div>
            <div>
              <span className="eyebrow block">Formation</span>
              {[draft.education.study_level, draft.education.field, draft.education.institution_name, draft.education.graduation_year].filter(Boolean).join(" · ") || "—"}
              <Incomplete gaps={idGaps.filter((g) => ["study_level", "institution_id", "graduation_year"].includes(g))} />
            </div>
          </div>
          {draft.skills.length > 0 && <p><span className="eyebrow block">Technologies</span>{draft.skills.map((s) => s.label).join(", ")}</p>}
          {groups.map((g) => g.items.length > 0 && (
            <div key={g.t}>
              <p className="eyebrow mb-1">{g.t}</p>
              <ul className="space-y-1.5">
                {g.items.map((it) => (
                  <li key={it.k} className="flex items-start justify-between gap-2">
                    <span className="min-w-0"><span className="block truncate">{it.label}</span><Incomplete gaps={it.gaps} /></span>
                    <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={it.go}>Utiliser</button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <button type="button" className="btn btn-ghost btn-sm" onClick={clear}>Effacer ce brouillon</button>
        </div>
      )}
    </section>
  );
}
