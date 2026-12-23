"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

/**
 * Classement en direct : actualise la page dès qu'un nouveau score est enregistré pour l'offre
 * (Supabase Realtime, filtré par la RLS), avec un repli par actualisation périodique et au retour sur l'onglet.
 */
export function LiveRefresh({ offerId, intervalMs = 20_000 }: { offerId: string; intervalMs?: number }) {
  const router = useRouter();
  const [live, setLive] = useState(false);
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel(`scores:${offerId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "score_results", filter: `offer_id=eq.${offerId}` }, () => router.refresh())
      .subscribe((status) => setLive(status === "SUBSCRIBED"));
    const timer = setInterval(() => document.visibilityState === "visible" && router.refresh(), intervalMs);
    const onFocus = () => router.refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      void supabase.removeChannel(channel);
    };
  }, [offerId, intervalMs, router]);
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-500" title="Le classement se met à jour automatiquement">
      <span className={`h-2 w-2 rounded-full ${live ? "animate-pulse bg-emerald-500" : "bg-slate-300"}`} />
      {live ? "En direct" : "Actualisation auto"}
    </span>
  );
}
