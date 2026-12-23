"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { ChatPanel } from "./ChatPanel";

/** Assistant flottant disponible sur toute la plateforme (étudiant, recruteur, visiteur). */
export function AssistantLauncher({ audience }: { audience: "student" | "company" | "guest" }) {
  const pathname = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // La page Coach intègre déjà le dialogue en grand.
  if (pathname.startsWith("/student/recommendations")) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls="assistant-drawer"
        className="fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full bg-slate-900 px-4 py-3 text-sm font-medium text-white shadow-lg transition hover:bg-slate-800">
        <span aria-hidden>✦</span> {open ? "Fermer" : audience === "company" ? "Assistant RH" : "Assistant"}
      </button>
      {open && (
        <div id="assistant-drawer" role="dialog" aria-label="Assistant PFE-MATCH"
          className="fixed inset-x-3 bottom-20 z-40 flex h-[min(36rem,calc(100vh-7rem))] flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl sm:inset-x-auto sm:right-5 sm:w-[26rem]">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-slate-900">{audience === "company" ? "Assistant RH" : audience === "student" ? "Coach PFE" : "Assistant PFE-MATCH"}</p>
              <p className="text-xs text-slate-500">{audience === "company" ? "Remplit et modifie vos offres · relecture avant enregistrement · FR / EN" : audience === "student" ? "Gratuit · pré-remplit ton profil avec ta confirmation · FR / EN" : "Gratuit · FR / EN"}</p>
            </div>
            <button type="button" onClick={() => setOpen(false)} className="btn btn-ghost btn-sm" aria-label="Fermer l'assistant">✕</button>
          </div>
          <ChatPanel audience={audience} pathname={pathname} compact />
        </div>
      )}
    </>
  );
}
