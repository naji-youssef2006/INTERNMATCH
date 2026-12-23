/** Rapprochement d'une saisie libre avec le catalogue : nom, nom sans code, alias, code. Jamais de similarité de texte. */
import { normalizeKey } from "../import/normalize";

/** Normalisation d'un nom de certification (casse, accents, ponctuation, tirets). */
export function normalizeCertName(value: string | null | undefined): string {
  return normalizeKey(value)
    .replace(/[–—]/g, "-")
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 'AWS Certified Cloud Practitioner (CLF-C02)' -> code 'CLF-C02', base 'AWS Certified Cloud Practitioner'. */
export function splitCertCode(name: string): { base: string; code: string | null } {
  const m = /^(.*?)\s*\(([A-Za-z0-9][A-Za-z0-9 ./-]{1,24})\)\s*$/.exec(name.trim());
  if (m && /\d|[A-Z]{2,}/.test(m[2])) return { base: m[1].trim(), code: m[2].trim() };
  return { base: name.trim(), code: null };
}

export type CatalogKeyRow = { cert_id: string; name: string; code: string | null; aliases: string[] };

/** Index clé normalisée -> cert_id. En cas de collision, la première entrée gagne (déterministe). */
export function buildCertIndex(rows: CatalogKeyRow[]): Map<string, string> {
  const index = new Map<string, string>();
  const add = (k: string | null | undefined, id: string) => {
    const key = normalizeCertName(k);
    if (key && !index.has(key)) index.set(key, id);
  };
  for (const r of [...rows].sort((a, b) => a.cert_id.localeCompare(b.cert_id))) {
    add(r.name, r.cert_id);
    add(splitCertCode(r.name).base, r.cert_id);
    if (r.code && r.code.length >= 3) add(r.code, r.cert_id);
    for (const a of r.aliases) add(a, r.cert_id);
  }
  return index;
}

export function matchCertification(input: string, index: Map<string, string>): string | null {
  const candidates = [input, splitCertCode(input).base, splitCertCode(input).code];
  for (const c of candidates) {
    const id = c ? index.get(normalizeCertName(c)) : undefined;
    if (id) return id;
  }
  return null;
}
