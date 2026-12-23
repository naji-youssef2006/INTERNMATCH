/**
 * Catalogue réaliste d'offres PFE 100 % IT (idempotent, reproductible).
 *   npx tsx scripts/seed-offers.ts            simulation : affiche ce qui serait supprimé / créé
 *   npx tsx scripts/seed-offers.ts --apply    sauvegarde puis applique
 * - Supprime les offres fictives / de test : slug demo-*, entreprises de test (source test_*). Les données liées
 *   (règles, candidatures, scores, décisions) partent par ON DELETE CASCADE. Sauvegarde JSON préalable hors dépôt.
 * - Crée ou met à jour (par slug) les offres du catalogue, rattachées à des entreprises fictives
 *   (source seed_it_catalog) : aucune offre n'est attribuée à une entreprise réelle.
 * - Outils rapprochés du référentiel skills (libellé ou alias) ; un outil du catalogue absent du référentiel y est
 *   ajouté (source custom, validé) pour devenir un vrai critère de score.
 * Requiert NEXT_PUBLIC_SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY.
 */
import "dotenv/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { OFFER_CATALOG, SEED_SOURCE, assertCatalogIsIt } from "../src/lib/offers/catalog";

const apply = process.argv.includes("--apply");
/** --purge : supprime aussi les anciennes offres du catalogue (slug it-*) absentes du catalogue actuel. */
const purge = process.argv.includes("--purge");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY manquantes.");
const db = createClient(url, key, { auth: { persistSession: false } });
const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
/** Résultat Supabase ou erreur explicite. `maybeSingle` peut renvoyer null : testé par l'appelant. */
const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what} : ${r.error.message}`);
  return r.data as T;
};

assertCatalogIsIt();

// 1. Offres fictives / de test à supprimer.
const testCompanies = must(await db.from("companies").select("id").like("source", "test_%"), "entreprises de test").map((c) => c.id);
const old = must<{ id: string; slug: string; title: string; status: string; company_id: string }[]>(await db.from("pfe_offers").select("id, slug, title, status, company_id").or(
  [`slug.like.demo-%`, testCompanies.length ? `company_id.in.(${testCompanies.join(",")})` : null].filter(Boolean).join(","),
), "offres fictives");
if (purge) {
  const keep = new Set(OFFER_CATALOG.map((o) => o.slug));
  const stale = must<{ id: string; slug: string; title: string; status: string; company_id: string }[]>(await db.from("pfe_offers").select("id, slug, title, status, company_id").like("slug", "it-%"), "ancien catalogue")
    .filter((o) => !keep.has(o.slug));
  old.push(...stale);
}
const kept = must(await db.from("pfe_offers").select("slug, title, status").not("slug", "like", "demo-%").not("slug", "like", "it-%"), "autres offres")
  .filter((o) => !old.some((x) => x.slug === o.slug));

// 2. Référentiel des outils.
const skills = must(await db.from("skills").select("skill_id, label").eq("review_status", "validated").range(0, 9999), "skills");
const aliases = must(await db.from("skill_aliases").select("skill_id, alias").range(0, 19999), "alias");
const byName = new Map<string, string>();
for (const s of skills) byName.set(norm(s.label), s.skill_id);
for (const a of aliases) if (!byName.has(norm(a.alias))) byName.set(norm(a.alias), a.skill_id);
// Outils du catalogue absents du référentiel : ajoutés (catégorie = domaine de la première offre qui les cite).
const missingTools = new Map<string, string>();
for (const c of OFFER_CATALOG) for (const n of [...c.requiredTools, ...c.optionalTools]) if (!byName.has(norm(n)) && !missingTools.has(n)) missingTools.set(n, c.domain);
const toolId = (label: string) => `custom:${norm(label).replace(/\+/g, "plus").replace(/#/g, "sharp").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
console.log(`Outils à ajouter au référentiel : ${missingTools.size}${missingTools.size ? ` (${[...missingTools.keys()].join(", ")})` : ""}`);
if (apply && missingTools.size) {
  must(await db.from("skills").upsert([...missingTools].map(([label, category_id]) => ({ skill_id: toolId(label), label, category_id, kind: "tool", source: "custom", review_status: "validated" })), { onConflict: "skill_id", ignoreDuplicates: true }), "ajout des outils");
  for (const [label] of missingTools) byName.set(norm(label), toolId(label));
}
const unknown = new Set<string>();
const resolve = (names: string[]) => names.map((n) => byName.get(norm(n)) ?? (unknown.add(n), null)).filter((x): x is string => Boolean(x));
const tasks = new Set(must(await db.from("task_taxonomy").select("task_id"), "tâches").map((t) => t.task_id));
const hasImageColumn = !(await db.from("pfe_offers").select("image_url").limit(1)).error;

console.log(`Offres fictives / de test à supprimer : ${old.length}`);
for (const o of old.slice(0, 40)) console.log(`  - ${o.title} (${o.slug})`);
console.log(`Offres conservées (hors catalogue, non marquées test) : ${kept.length}`);
for (const o of kept) console.log(`  · ${o.title} [${o.status}]`);
console.log(`Offres du catalogue IT : ${OFFER_CATALOG.length} · colonne image_url : ${hasImageColumn ? "oui" : "non (migration 0012 à appliquer)"}`);
if (!apply) {
  console.log("Simulation terminée. Relancez avec --apply pour appliquer.");
  process.exit(0);
}

// 3. Sauvegarde puis suppression.
if (old.length) {
  const full = must(await db.from("pfe_offers").select("*").in("id", old.map((o) => o.id)), "sauvegarde");
  const dir = path.join(os.homedir(), "pfe-backups");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-offers.json`);
  fs.writeFileSync(file, JSON.stringify(full, null, 2));
  console.log(`Sauvegarde : ${file}`);
  for (let i = 0; i < old.length; i += 100) must(await db.from("pfe_offers").delete().in("id", old.slice(i, i + 100).map((o) => o.id)), "suppression");
}

// 4. Entreprises fictives du catalogue (une par nom).
const companyId = new Map<string, string>();
for (const name of [...new Set(OFFER_CATALOG.map((o) => o.company))]) {
  const city = OFFER_CATALOG.find((o) => o.company === name)!.city;
  const found = must<{ id: string } | null>(await db.from("companies").select("id").eq("source", SEED_SOURCE).eq("name", name).maybeSingle(), "entreprise");
  const id = found?.id ?? must<{ id: string }>(await db.from("companies").insert({ name, city, sector: "Technologies de l'information", source: SEED_SOURCE, it_probable: "oui", verified_by_admin: false }).select("id").single(), "création entreprise").id;
  companyId.set(name, id);
}

// 5. Offres (upsert par slug) et règles de score.
let created = 0, updated = 0;
for (const [i, o] of OFFER_CATALOG.entries()) {
  const row = {
    slug: o.slug, title: o.title, company_id: companyId.get(o.company)!, city: o.city, duration_months: o.durationMonths, positions: o.positions,
    description: o.description, domain_category_id: o.domain, profile_mode: o.profileMode ?? "standard", status: "published",
    published_at: new Date(Date.now() - i * 6 * 3_600_000).toISOString(), deadline_at: null, created_by: null,
    ...(hasImageColumn ? { image_url: o.imageUrl ?? null } : {}),
  };
  const existing = must<{ id: string } | null>(await db.from("pfe_offers").select("id").eq("slug", o.slug).maybeSingle(), "offre");
  let id: string;
  if (existing) {
    must(await db.from("pfe_offers").update(row).eq("id", existing.id), "mise à jour");
    updated++;
    id = existing.id;
  } else {
    id = must<{ id: string }>(await db.from("pfe_offers").insert(row).select("id").single(), "création offre").id;
    created++;
  }
  const required = resolve(o.requiredTools);
  if (!required.length) throw new Error(`Aucun outil indispensable résolu pour ${o.slug}`);
  const optional = resolve(o.optionalTools).filter((s) => !required.includes(s));
  const rules = [
    ...required.map((skill_id) => ({ offer_id: id, criterion: "required_tool", skill_id, value: null, points: 3 })),
    ...optional.map((skill_id) => ({ offer_id: id, criterion: "desired_tool", skill_id, value: null, points: 1 })),
    ...o.tasks.filter((t) => tasks.has(t)).map((value) => ({ offer_id: id, criterion: "task", skill_id: null, value, points: 2 })),
    { offer_id: id, criterion: "reliability_signal", skill_id: null, value: "public_link", points: 1 },
  ];
  must(await db.from("offer_project_rules").delete().eq("offer_id", id), "règles");
  must(await db.from("offer_project_rules").insert(rules), "règles projets");
  must(await db.from("offer_experience_rules").delete().eq("offer_id", id), "règles exp.");
  must(await db.from("offer_experience_rules").insert([["over_24m", 5], ["12_24m", 3], ["under_12m", 1]].map(([value, points]) => ({ offer_id: id, criterion: "duration", value, points }))), "règles expériences");
  must(await db.from("offer_weights").upsert({ offer_id: id, w_projects: 70, w_certifications: 0, w_experiences: 30 }, { onConflict: "offer_id" }), "pondérations");
}
// Entreprises du catalogue devenues sans offre (anciens noms fictifs) : supprimées.
if (purge) {
  const seedCompanies = must<{ id: string; name: string }[]>(await db.from("companies").select("id, name").eq("source", SEED_SOURCE), "entreprises catalogue");
  const used = new Set(companyId.values());
  const empty = seedCompanies.filter((c) => !used.has(c.id));
  if (empty.length) must(await db.from("companies").delete().in("id", empty.map((c) => c.id)), "entreprises vides");
  console.log(`Entreprises du catalogue supprimées (sans offre) : ${empty.length}`);
}
const { count: total } = await db.from("pfe_offers").select("id", { count: "exact", head: true }).like("slug", "it-%").eq("status", "published");
console.log(`Supprimées : ${old.length} · créées : ${created} · mises à jour : ${updated}`);
if (unknown.size) console.log(`Outils absents du référentiel (ignorés) : ${[...unknown].join(", ")}`);
console.log(`Offres IT publiées en base (catalogue) : ${total ?? "?"}`);
