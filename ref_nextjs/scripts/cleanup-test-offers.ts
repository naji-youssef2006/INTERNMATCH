/**
 * Nettoyage des offres de test (« PFE P13 1 », entreprises « P13 d5b16104 »).
 *   npx tsx scripts/cleanup-test-offers.ts            vérification seule (SELECT), rien n'est supprimé
 *   npx tsx scripts/cleanup-test-offers.ts --apply    sauvegarde JSON (~/pfe-backups) puis suppression
 * Supprime les offres de test, puis les entreprises factices restées sans offre et jamais revendiquées.
 * Les règles, candidatures et scores liés partent par ON DELETE CASCADE. Requiert NEXT_PUBLIC_SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY.
 * Équivalent SQL à lancer à la main : supabase/cleanup/cleanup_test_offers.sql.
 */
import "dotenv/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { TEST_TITLE_HEX_RE, isTestOffer, looksLikeTestCompany } from "../src/lib/offers/company-name";
const apply = process.argv.includes("--apply");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY manquantes.");
const db = createClient(url, key, { auth: { persistSession: false } });
/** Lit toutes les pages (PostgREST plafonne une requête à 1000 lignes). */
async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, what: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(`${what} : ${error.message}`);
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) return out;
  }
}

async function main() {
  type Row = { id: string; title: string | null; status: string | null; company_id: string; companies: { id: string; name: string; claimed_by: string | null } | null };
  const rows = await fetchAll<Row>((a, b) => db.from("pfe_offers").select("*, companies(id, name, claimed_by)").order("id").range(a, b) as unknown as PromiseLike<{ data: Row[] | null; error: { message: string } | null }>, "pfe_offers");
  const targets = rows.filter((o) => isTestOffer({ title: o.title, company: o.companies?.name }));
  const targetIds = new Set(targets.map((o) => o.id));
  const counts = new Map<string, number>();
  if (targets.length) {
    const { data: apps } = await db.from("applications").select("offer_id").in("offer_id", [...targetIds]);
    for (const a of apps ?? []) counts.set(a.offer_id as string, (counts.get(a.offer_id as string) ?? 0) + 1);
  }
  console.log(`\nOffres de test (${targets.length}) :`);
  console.table(targets.map((o) => ({ id: o.id.slice(0, 8), title: o.title, status: o.status, company: o.companies?.name, claimed: Boolean(o.companies?.claimed_by), applications: counts.get(o.id) ?? 0 })));
  const targetCompanyIds = [...new Set(targets.map((o) => o.company_id))];
  const comps = await fetchAll<{ id: string; name: string; claimed_by: string | null }>((a, b) => db.from("companies").select("id, name, claimed_by").or(`name.ilike.P%,name.ilike.Test%${targetCompanyIds.length ? `,id.in.(${targetCompanyIds.join(",")})` : ""}`).order("id").range(a, b), "companies");
  const stays = new Set(rows.filter((o) => !targetIds.has(o.id)).map((o) => o.company_id));
  const targetCompanies = new Set(targets.map((o) => o.company_id));
  // Entreprise à suffixe hexadécimal (« Reco c9c3d186 ») : factice seulement si elle est liée à une offre de test.
  const fake = comps.filter((c) => (looksLikeTestCompany(c.name) || (targetCompanies.has(c.id) && TEST_TITLE_HEX_RE.test(c.name))) && !c.claimed_by && !stays.has(c.id));
  console.log(`Entreprises factices à supprimer (${fake.length}) :`);
  console.table(fake.map((c) => ({ id: String(c.id).slice(0, 8), name: c.name })));
  if (!apply) { console.log("Simulation : rien n'a été supprimé. Relance avec --apply après validation."); return; }

  const dir = path.join(os.homedir(), "pfe-backups");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `test-offers-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify({ offers: targets, companies: fake }, null, 2));
  console.log(`Sauvegarde : ${file}`);
  if (targets.length) {
    const { error: e1 } = await db.from("pfe_offers").delete().in("id", [...targetIds]);
    if (e1) throw new Error(`suppression des offres : ${e1.message}`);
  }
  if (fake.length) {
    const { error: e2 } = await db.from("companies").delete().in("id", fake.map((c) => c.id));
    if (e2) throw new Error(`suppression des entreprises : ${e2.message}`);
  }
  console.log(`Supprimé : ${targets.length} offre(s), ${fake.length} entreprise(s).`);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
