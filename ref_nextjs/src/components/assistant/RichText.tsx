"use client";

import { useState } from "react";
import { inlineParts, parseRich } from "@/lib/rich-text";

function Inline({ text }: { text: string }) {
  return <>{inlineParts(text).map((p, i) => p.kind === "code"
    ? <code key={i} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-slate-800">{p.value}</code>
    : p.kind === "bold" ? <strong key={i}>{p.value}</strong> : <span key={i}>{p.value}</span>)}</>;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950" data-testid="code-block">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-1 text-[11px] text-slate-400">
        <span className="font-mono">{lang}</span>
        <button type="button" className="rounded px-1.5 py-0.5 hover:bg-slate-800 hover:text-white"
          onClick={async () => { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
          {copied ? "Copié ✓" : "Copier"}
        </button>
      </div>
      <pre className="max-h-[28rem] overflow-auto p-3 text-xs leading-relaxed text-slate-100"><code className="font-mono">{code}</code></pre>
    </div>
  );
}

/** Réponse longue de l'assistant : titres, listes, paragraphes et blocs de code complets (bouton Copier). */
export function RichText({ text }: { text: string }) {
  return (
    <div className="space-y-2 text-sm text-slate-800" data-testid="rich-text">
      {parseRich(text).map((b, i) => {
        if (b.type === "code") return <CodeBlock key={i} lang={b.lang} code={b.code} />;
        if (b.type === "heading") return <p key={i} className="pt-1 font-semibold text-slate-900"><Inline text={b.text} /></p>;
        if (b.type === "list") {
          const L = b.ordered ? "ol" : "ul";
          return <L key={i} className={`space-y-1 pl-5 ${b.ordered ? "list-decimal" : "list-disc"}`}>{b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}</L>;
        }
        return <p key={i}><Inline text={b.text} /></p>;
      })}
    </div>
  );
}
