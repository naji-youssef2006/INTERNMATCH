/** Squelette de chargement léger (navigation instantanée). */
export default function Loading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Chargement">
      <div className="space-y-2 border-b border-slate-200 pb-5">
        <div className="h-3 w-28 animate-pulse rounded bg-slate-200" />
        <div className="h-7 w-72 animate-pulse rounded bg-slate-200" />
        <div className="h-3 w-96 max-w-full animate-pulse rounded bg-slate-100" />
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="card flex gap-4 p-4">
            <div className="h-12 w-12 animate-pulse rounded-lg bg-slate-200" />
            <div className="flex-1 space-y-2">
              <div className="h-4 w-2/3 animate-pulse rounded bg-slate-200" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-slate-100" />
              <div className="h-3 w-5/6 animate-pulse rounded bg-slate-100" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}