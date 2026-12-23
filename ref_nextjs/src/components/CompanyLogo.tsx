/** Logo d'entreprise avec repli élégant : monogramme coloré déterministe. */
const PALETTE = ["bg-indigo-600", "bg-emerald-600", "bg-sky-600", "bg-amber-600", "bg-rose-600", "bg-violet-600", "bg-teal-600", "bg-slate-700"];

export function monogram(name: string): { initials: string; color: string } {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean);
  const initials = (words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2)).toUpperCase();
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { initials, color: PALETTE[h % PALETTE.length] };
}

export function CompanyLogo({ name, url, size = 48 }: { name: string; url?: string | null; size?: number }) {
  const style = { width: size, height: size };
  if (url && /^https:\/\//.test(url)) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt={`Logo ${name}`} style={style} className="shrink-0 rounded-lg border border-slate-200 bg-white object-contain p-1" loading="lazy" referrerPolicy="no-referrer" />;
  }
  const m = monogram(name || "?");
  return (
    <span aria-label={`Logo ${name}`} role="img" style={{ ...style, fontSize: size * 0.38 }}
      className={`flex shrink-0 items-center justify-center rounded-lg font-semibold text-white ${m.color}`}>
      {m.initials}
    </span>
  );
}
