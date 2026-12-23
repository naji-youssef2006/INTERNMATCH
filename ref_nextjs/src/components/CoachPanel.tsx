"use client";

import { usePathname } from "next/navigation";
import { ChatPanel } from "@/components/assistant/ChatPanel";
import type { RoleId } from "@/lib/roles-catalog";

/** Coach PFE intégré à une page (dialogue multi-tours, sélecteur de poste, outils tracés). */
export function CoachPanel({ initialRole = null, syncRoleToUrl = false }: { initialRole?: RoleId | null; syncRoleToUrl?: boolean }) {
  const pathname = usePathname() ?? "/student";
  return (
    <section className="card space-y-3" data-testid="coach">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="section-title">Coach PFE (Agent IA)</h2>
          <p className="muted">Discute librement en français ou en anglais : chaque chiffre est calculé par la plateforme, rien n&apos;est modifié.</p>
        </div>
        <span className="badge badge-blue">Gratuit · encadré</span>
      </div>
      <ChatPanel audience="student" pathname={pathname} initialRole={initialRole} syncRoleToUrl={syncRoleToUrl} />
    </section>
  );
}
