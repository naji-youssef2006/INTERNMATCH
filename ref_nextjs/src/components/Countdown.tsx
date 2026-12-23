"use client";

import { useEffect, useState } from "react";
import { timeLeft } from "@/lib/offers/time";

/** Badge de temps restant, mis à jour en direct (chaque minute, chaque seconde la dernière heure). */
export function Countdown({ deadline, className = "" }: { deadline: string | null | undefined; className?: string }) {
  const [now, setNow] = useState(() => new Date());
  const t = timeLeft(deadline, now);
  useEffect(() => {
    if (!t || t.expired) return;
    const id = setInterval(() => setNow(new Date()), t.ms < 3_600_000 ? 1000 : 60_000);
    return () => clearInterval(id);
  }, [t]);
  if (!t) return null;
  const tone = t.expired ? "badge-red" : t.urgent ? "badge-amber" : "badge-green";
  return <span className={`badge ${tone} ${className}`} data-testid="countdown" suppressHydrationWarning>⏱ {t.label}</span>;
}
