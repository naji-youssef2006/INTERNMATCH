/** Composants d'interface partagés (serveur ou client). */
import Link from "next/link";

export function PageHeader({ eyebrow, title, description, actions }: {
  eyebrow?: string; title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0 space-y-1">
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1 className="page-title">{title}</h1>
        {description && <p className="muted max-w-2xl">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Alert({ kind = "error", children }: { kind?: "error" | "success" | "warning"; children: React.ReactNode }) {
  return <p role={kind === "error" ? "alert" : "status"} className={`alert alert-${kind}`}>{children}</p>;
}

export function EmptyState({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="card flex flex-col items-center gap-2 border-dashed py-10 text-center">
      <p className="text-sm font-medium text-slate-900">{title}</p>
      {description && <p className="muted max-w-sm">{description}</p>}
      {action}
    </div>
  );
}

const STATUS_STYLE: Record<string, { label: string; cls: string }> = {
  submitted: { label: "Reçue", cls: "badge-slate" },
  shortlisted: { label: "Présélectionnée", cls: "badge-blue" },
  interview: { label: "Entretien", cls: "badge-amber" },
  rejected: { label: "Non retenue", cls: "badge-red" },
  accepted: { label: "Acceptée", cls: "badge-green" },
  draft: { label: "Brouillon", cls: "badge-slate" },
  published: { label: "Publiée", cls: "badge-green" },
  closed: { label: "Clôturée", cls: "badge-amber" },
};

export function StatusBadge({ status }: { status: string }) {
  const s = STATUS_STYLE[status] ?? { label: status, cls: "badge-slate" };
  return <span className={`badge ${s.cls}`}>{s.label}</span>;
}

export function Stepper({ steps, current, href }: { steps: string[]; current: number; href: (i: number) => string }) {
  return (
    <nav aria-label="Étapes" className="flex flex-wrap gap-1 rounded-xl bg-slate-100/80 p-1">
      {steps.map((label, i) => {
        const n = i + 1;
        const active = n === current;
        return (
          <Link key={label} href={href(n)} aria-current={active ? "step" : undefined} className={`tab ${active ? "tab-active" : ""}`}>
            <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] ${active ? "bg-slate-900 text-white" : "bg-white text-slate-500 ring-1 ring-slate-200"}`}>{n}</span>
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

export function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="card p-4">
      <p className="eyebrow">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}
