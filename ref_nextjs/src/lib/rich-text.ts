/** Découpage Markdown minimal et sûr (aucun HTML interprété) pour les réponses longues de l'assistant. Pur. */
export type RichBlock =
  | { type: "code"; lang: string; code: string }
  | { type: "heading"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "para"; text: string };

export function parseRich(md: string): RichBlock[] {
  const out: RichBlock[] = [];
  const lines = md.replace(/\r/g, "").split("\n");
  let para: string[] = [];
  const flush = () => { if (para.length) out.push({ type: "para", text: para.join(" ") }); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*```\s*([\w+#.-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      // Bloc de code conservé tel quel, ligne par ligne (jamais tronqué) ; un bloc non fermé va jusqu'à la fin.
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      out.push({ type: "code", lang: fence[1] || "text", code: code.join("\n") });
      continue;
    }
    const h = /^\s{0,3}#{1,6}\s+(.+)$/.exec(line);
    if (h) { flush(); out.push({ type: "heading", text: h[1].trim() }); continue; }
    const li = /^\s*(?:([-*•])|(\d+)[.)])\s+(.+)$/.exec(line);
    if (li) {
      flush();
      const ordered = Boolean(li[2]);
      const last = out.at(-1);
      if (last?.type === "list" && last.ordered === ordered) last.items.push(li[3]);
      else out.push({ type: "list", ordered, items: [li[3]] });
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    para.push(line.trim());
  }
  flush();
  return out;
}

/** Morceaux en ligne : `code` et **gras**. */
export function inlineParts(text: string): { kind: "text" | "code" | "bold"; value: string }[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean).map((p) =>
    p.startsWith("`") && p.endsWith("`") && p.length > 2 ? { kind: "code" as const, value: p.slice(1, -1) }
      : p.startsWith("**") && p.endsWith("**") && p.length > 4 ? { kind: "bold" as const, value: p.slice(2, -2) }
        : { kind: "text" as const, value: p });
}
