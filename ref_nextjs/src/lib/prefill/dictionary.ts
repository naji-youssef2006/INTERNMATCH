import type { SupabaseClient } from "@supabase/supabase-js";
import type { PrefillDictionary } from "./match";

async function all<T>(db: SupabaseClient, table: string, cols: string, filter?: (q: any) => any): Promise<T[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from(table).select(cols).range(from, from + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw new Error(`${table} : ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) return out;
  }
}

/** Référentiels publics utilisés par les extracteurs (lecture seule). */
export async function loadPrefillDictionary(db: SupabaseClient): Promise<PrefillDictionary> {
  const [skills, aliases, tasks, cfg, institutions, certs, certAliases] = await Promise.all([
    all<{ skill_id: string; label: string }>(db, "skills", "skill_id, label", (q) => q.eq("source", "custom").eq("review_status", "validated")),
    all<{ skill_id: string; alias: string }>(db, "skill_aliases", "skill_id, alias", (q) => q.like("skill_id", "custom:%")),
    all<{ task_id: string; label_fr: string }>(db, "task_taxonomy", "task_id, label_fr"),
    db.from("app_config").select("value").eq("key", "cities").maybeSingle(),
    all<{ etablissement_id: string; nom: string; abreviation: string | null }>(db, "institutions", "etablissement_id, nom, abreviation"),
    all<{ cert_id: string; name: string; code: string | null }>(db, "certification_catalog", "cert_id, name, code", (q) => q.eq("review_status", "validated")),
    all<{ cert_id: string; alias: string }>(db, "certification_aliases", "cert_id, alias"),
  ]);
  const byS = new Map<string, string[]>();
  for (const a of aliases) byS.set(a.skill_id, [...(byS.get(a.skill_id) ?? []), a.alias]);
  const byC = new Map<string, string[]>();
  for (const a of certAliases) byC.set(a.cert_id, [...(byC.get(a.cert_id) ?? []), a.alias]);
  return {
    skills: skills.map((s) => ({ ...s, aliases: byS.get(s.skill_id) ?? [] })),
    tasks: tasks.map((t) => ({ id: t.task_id, label: t.label_fr })),
    cities: (cfg.data?.value as string[]) ?? [],
    institutions: institutions.map((i) => ({ id: i.etablissement_id, nom: i.nom, abreviation: i.abreviation })),
    certs: certs.map((c) => ({ ...c, aliases: byC.get(c.cert_id) ?? [] })),
  };
}

/**
 * Dictionnaire mis en cache 10 minutes par processus serveur : référentiels publics (aucune donnée personnelle),
 * utilisés à chaque message de l'assistant. Une erreur n'est jamais mise en cache.
 */
const TTL_MS = 10 * 60 * 1000;
let cached: { at: number; value: Promise<PrefillDictionary> } | null = null;
export function cachedPrefillDictionary(db: SupabaseClient, now = Date.now()): Promise<PrefillDictionary> {
  if (cached && now - cached.at < TTL_MS) return cached.value;
  const value = loadPrefillDictionary(db);
  cached = { at: now, value };
  value.catch(() => { if (cached?.value === value) cached = null; });
  return value;
}
