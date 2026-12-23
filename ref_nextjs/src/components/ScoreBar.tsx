/** Barre de score empilée : contribution de chaque catégorie (W × S) au total sur 100. */
export function ScoreBar({ weights, s }: {
  weights: { projects: number; certifications: number; experiences: number };
  s: { projects: number; certifications: number; experiences: number };
}) {
  const parts = [
    { k: "Projets", v: weights.projects * s.projects, c: "bg-blue-600" },
    { k: "Certifications", v: weights.certifications * s.certifications, c: "bg-emerald-600" },
    { k: "Expériences", v: weights.experiences * s.experiences, c: "bg-amber-500" },
  ];
  return (
    <div className="flex h-3 w-full overflow-hidden rounded bg-slate-200" role="img"
      aria-label={parts.map((p) => `${p.k} ${p.v.toFixed(1)}`).join(", ")}>
      {parts.map((p) => (
        <div key={p.k} className={p.c} style={{ width: `${Math.max(0, Math.min(100, p.v))}%` }} title={`${p.k} : ${p.v.toFixed(1)}`} />
      ))}
    </div>
  );
}
