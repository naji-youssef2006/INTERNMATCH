import Link from "next/link";
import { explainTrend, isRising, trendCoverage, type TrendRadar } from "@/lib/market";
import type { Candidate } from "@/lib/scoring/types";

/** Encart synthétique « Ce qui devient de plus en plus important » (3 éléments). */
export function TrendsStrip({ radar, candidate }: { radar: TrendRadar; candidate?: Candidate | null }) {
  if (!radar.totalOffers) return null;
  const rising = radar.items.filter(isRising);
  const list = (rising.length ? rising : radar.items).slice(0, 3);
  if (!list.length) return null;
  return (
    <section className="card space-y-2 p-4" data-testid="trends-strip">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title">{rising.length ? "Ce qui devient de plus en plus important" : "Priorités du marché PFE"}</h2>
        <Link href="/student/recommendations" className="link text-xs">Radar complet et simulations →</Link>
      </div>
      <ul className="grid gap-2 md:grid-cols-3">
        {list.map((t) => {
          const cov = candidate ? trendCoverage(t, candidate) : null;
          return (
            <li key={`${t.kind}:${t.key}`} className="rounded-lg border border-slate-100 p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{t.label}</span>
                <span className={`badge ${t.status === "En forte hausse" ? "badge-green" : t.status === "Émergent" ? "badge-blue" : t.status === "En baisse" ? "badge-red" : "badge-slate"}`}>{t.status}</span>
              </div>
              <p className="mt-1 text-xs text-slate-600">{explainTrend(t, radar)}</p>
              {cov && <p className={`mt-1 text-xs font-medium ${cov.has ? "text-emerald-700" : "text-amber-800"}`}>{cov.text}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
