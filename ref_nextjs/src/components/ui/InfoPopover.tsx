"use client";

import { useEffect, useId, useRef, useState } from "react";

/**
 * Aide au clic : une icône « ? » (ou un libellé) qui affiche une courte explication.
 * Échap ou clic extérieur ferment ; le focus revient au bouton.
 */
export function InfoPopover({ children, label, title, align = "left" }: {
  children: React.ReactNode;
  /** Libellé visible (ex. « Comment ça marche ? ») ; à défaut, icône « ? ». */
  label?: string;
  title?: string;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); btn.current?.focus(); }
    };
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <span ref={root} className="relative inline-flex align-middle">
      <button ref={btn} type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}
        aria-label={label ? undefined : `Aide${title ? ` : ${title}` : ""}`}
        className={label
          ? "inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:text-brand-700 hover:underline"
          : "inline-flex h-5 w-5 items-center justify-center rounded-full border border-slate-300 bg-white text-[11px] font-semibold text-slate-500 hover:border-brand-500 hover:text-brand-600"}>
        {label ?? "?"}
      </button>
      {open && (
        <span id={id} role="note"
          className={`absolute top-full z-40 mt-2 block w-72 max-w-[80vw] rounded-xl border border-slate-200 bg-white p-3 text-left text-xs font-normal leading-relaxed text-slate-700 shadow-xl ${align === "right" ? "right-0" : "left-0"}`}>
          {title && <span className="mb-1 block text-sm font-semibold text-slate-900">{title}</span>}
          {children}
        </span>
      )}
    </span>
  );
}
