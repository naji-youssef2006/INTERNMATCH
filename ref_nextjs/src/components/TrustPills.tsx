import { cohortPosition } from "@/lib/whatif";

/** Badges discrets : indice de preuve et percentile dans la cohorte de l'offre. */
export function TrustPills({ row, totals }: { row: { trustScore?: number | null; score: { total: number } | null }; totals: number[] }) {
  const mine = row.score?.total ?? 0;
  const others = [...totals];
  others.splice(others.indexOf(mine), 1);
  const { percentile } = cohortPosition(others, mine);
  const t = row.trustScore;
  const cls = t == null ? "badge-slate" : t >= 70 ? "badge-green" : t >= 40 ? "badge-amber" : "badge-slate";
  return (
    <span className="inline-flex items-center gap-1.5" data-testid="trust">
      <span className={`badge ${cls}`} title="Part du score issue de preuves vérifiées">Preuve {t == null ? "—" : `${Math.round(t)} %`}</span>
      <span className="badge badge-slate" title="Position dans la cohorte de l'offre">P{percentile}</span>
    </span>
  );
}
