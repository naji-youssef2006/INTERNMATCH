"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";

type Ctx = { close: () => void };
const DrawerContext = createContext<Ctx | null>(null);

/** Ferme le tiroir ou la fenêtre parente (null hors tiroir). */
export function useCloseDrawer(): (() => void) | null {
  return useContext(DrawerContext)?.close ?? null;
}

/** Ferme le tiroir parent dès qu'une action renvoie `ok: true`. */
export function useCloseOnSuccess(state: { ok: boolean } | null | undefined) {
  const close = useCloseDrawer();
  useEffect(() => {
    if (state?.ok) close?.();
  }, [state, close]);
}

export type ActionDrawerProps = {
  /** Contenu du bouton déclencheur. */
  label: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  /** `drawer` : panneau latéral ; `modal` : fenêtre centrée. */
  variant?: "drawer" | "modal";
  triggerClassName?: string;
  triggerLabel?: string;
  /** Ouvert au premier rendu (ex. lien profond `?add=project`). */
  defaultOpen?: boolean;
  /** Paramètre d'URL retiré à la fermeture (lien profond). */
  clearParam?: string;
  size?: "md" | "lg";
  children: React.ReactNode;
};

/**
 * Bouton d'action qui ouvre un panneau (tiroir latéral ou fenêtre modale) contenant un formulaire.
 * Le contenu n'est monté qu'à l'ouverture. Accessible : <dialog> natif (piège du focus, Échap),
 * aria-expanded / aria-controls sur le déclencheur, focus rendu au déclencheur à la fermeture.
 */
export function ActionDrawer({
  label, title, description, variant = "drawer", triggerClassName = "btn btn-primary btn-sm", triggerLabel,
  defaultOpen = false, clearParam, size = "md", children,
}: ActionDrawerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const close = useCallback(() => {
    setOpen(false);
    if (clearParam && typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has(clearParam)) {
        url.searchParams.delete(clearParam);
        window.history.replaceState(window.history.state, "", url.toString());
      }
    }
    requestAnimationFrame(() => trigger.current?.focus());
  }, [clearParam]);

  const width = size === "lg" ? "max-w-2xl" : "max-w-lg";
  const panel = variant === "drawer"
    ? `m-0 ml-auto h-dvh max-h-dvh w-full ${width} rounded-none sm:rounded-l-2xl`
    : `m-auto max-h-[90dvh] w-[calc(100%-2rem)] ${width} rounded-2xl`;

  return (
    <>
      <button ref={trigger} type="button" className={triggerClassName} aria-haspopup="dialog" aria-expanded={open} aria-controls={id}
        aria-label={triggerLabel} onClick={() => setOpen(true)}>
        {label}
      </button>
      <dialog
        ref={dialog}
        id={id}
        aria-labelledby={`${id}-title`}
        className={`${panel} border-0 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/40 backdrop:backdrop-blur-[1px]`}
        onClose={() => open && close()}
        onCancel={(e) => { e.preventDefault(); close(); }}
        onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      >
        {open && (
          <DrawerContext.Provider value={{ close }}>
            <div className="flex h-full max-h-[inherit] flex-col">
              <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
                <div className="min-w-0">
                  <h2 id={`${id}-title`} className="text-base font-semibold">{title}</h2>
                  {description && <div className="mt-0.5 text-sm text-slate-500">{description}</div>}
                </div>
                <button type="button" className="btn btn-ghost btn-sm -mr-2" onClick={close} aria-label="Fermer">✕</button>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
            </div>
          </DrawerContext.Provider>
        )}
      </dialog>
    </>
  );
}

/** Variante fenêtre modale centrée. */
export function ActionModal(props: Omit<ActionDrawerProps, "variant">) {
  return <ActionDrawer {...props} variant="modal" />;
}
