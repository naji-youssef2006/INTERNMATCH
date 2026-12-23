/** Date limite et temps restant (phase 11). Pur. */
export type TimeLeft = { expired: boolean; urgent: boolean; ms: number; label: string };

export const URGENT_MS = 48 * 3_600_000;

export function timeLeft(deadline: string | Date | null | undefined, now: Date = new Date()): TimeLeft | null {
  if (!deadline) return null;
  const end = new Date(deadline).getTime();
  if (!Number.isFinite(end)) return null;
  const ms = end - now.getTime();
  if (ms <= 0) return { expired: true, urgent: false, ms: 0, label: "Candidatures closes" };
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  const minutes = Math.max(1, Math.floor((ms % 3_600_000) / 60_000));
  const plural = (n: number, w: string) => `${n} ${w}${n > 1 ? "s" : ""}`;
  const label = days >= 1
    ? `Il reste ${plural(days, "jour")}${days < 7 && hours ? ` et ${hours} h` : ""}`
    : hours >= 1 ? `Il reste ${hours} h ${minutes} min` : `Il reste ${plural(minutes, "minute")}`;
  return { expired: false, urgent: ms < URGENT_MS, ms, label };
}

export const isOfferOpen = (o: { status?: string | null; deadline_at?: string | null }, now = new Date()) =>
  o.status === "published" && !(timeLeft(o.deadline_at, now)?.expired ?? false);

/** Valeur d'un champ datetime-local (heure locale) -> ISO ; vide -> null. */
export function localInputToIso(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/** ISO -> valeur de champ datetime-local (YYYY-MM-DDTHH:mm, heure locale). */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
