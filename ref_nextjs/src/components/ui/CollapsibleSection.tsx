"use client";

import { useId, useState } from "react";

/**
 * Bloc replié par défaut : titre court + badge résumé ; le détail ne s'affiche qu'au clic.
 * Le contenu replié n'est pas rendu (pas de mur de texte dans le DOM visible ni pour les lecteurs d'écran).
 */
export function CollapsibleSection({
  title, badge, summary, actions, defaultOpen = false, openLabel = "Afficher", closeLabel = "Masquer",
  className = "card p-4", children, testId,
}: {
  title: React.ReactNode;
  badge?: React.ReactNode;
  summary?: React.ReactNode;
  /** Actions toujours visibles (ex. bouton « + Ajouter »). */
  actions?: React.ReactNode;
  defaultOpen?: boolean;
  openLabel?: string;
  closeLabel?: string;
  className?: string;
  children: React.ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <section className={className} data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="section-title truncate">{title}</h2>
          {badge != null && <span className="badge badge-slate">{badge}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
            {open ? closeLabel : openLabel}
            <span aria-hidden className={`transition-transform ${open ? "rotate-180" : ""}`}>▾</span>
          </button>
        </div>
      </div>
      {summary && !open && <div className="mt-2 text-sm text-slate-600">{summary}</div>}
      <div id={id} hidden={!open} className="mt-3">
        {open && children}
      </div>
    </section>
  );
}
