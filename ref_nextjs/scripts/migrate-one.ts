/**
 * Applique UNE migration précise, dans une transaction, avec sauvegarde préalable des rôles.
 *   npx tsx scripts/migrate-one.ts 0011_company_allowlist.sql --dry-run   (lecture seule)
 *   npx tsx scripts/migrate-one.ts 0011_company_allowlist.sql             (sauvegarde + application)
 * Sauvegarde : ~/pfe-backups/<date>-roles.json (hors du dépôt : contient des emails).
 * Requiert SUPABASE_DB_URL.
 */
import "dotenv/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";

const [file, flag] = process.argv.slice(2);
const dry = flag === "--dry-run";
if (!file || !/^\d{4}_[a-z0-9_]+\.sql$/.test(file)) throw new Error("Usage : tsx scripts/migrate-one.ts <NNNN_nom.sql> [--dry-run]");
const sqlPath = path.join(process.cwd(), "supabase", "migrations", file);
if (!process.env.SUPABASE_DB_URL) throw new Error("SUPABASE_DB_URL manquante.");

const client = new Client({ connectionString: process.env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  await client.query("create schema if not exists pfe_meta; create table if not exists pfe_meta.migrations (name text primary key, applied_at timestamptz default now())");
  const already = (await client.query("select 1 from pfe_meta.migrations where name = $1", [file])).rowCount;
  const roles = (await client.query(
    `select p.id, p.email, p.role, u.raw_app_meta_data->>'role' as meta_role
       from public.profiles p left join auth.users u on u.id = p.id
      where p.role in ('company', 'admin') or u.raw_app_meta_data->>'role' in ('company', 'admin')`,
  )).rows as { id: string; email: string; role: string; meta_role: string | null }[];
  const keep = roles.filter((r) => r.email?.trim().toLowerCase() === "naji.youssef2006@gmail.com");
  console.log(`Migration ${file} : ${already ? "déjà enregistrée" : "non appliquée"}.`);
  console.log(`Comptes company/admin actuels : ${roles.length} (conservés : ${keep.length}, basculés en student : ${roles.length - keep.length}).`);
  if (dry) process.exit(0);

  const dir = path.join(os.homedir(), "pfe-backups");
  fs.mkdirSync(dir, { recursive: true });
  const backup = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-roles.json`);
  fs.writeFileSync(backup, JSON.stringify(roles, null, 2));
  console.log(`Sauvegarde : ${backup}`);

  await client.query("begin");
  try {
    await client.query(fs.readFileSync(sqlPath, "utf8"));
    await client.query("insert into pfe_meta.migrations(name) values ($1) on conflict do nothing", [file]);
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  }
  await client.query("notify pgrst, 'reload schema'");
  const after = (await client.query(
    `select p.role, count(*)::int as n from public.profiles p group by p.role order by p.role`,
  )).rows;
  const allow = (await client.query("select email from public.company_allowlist")).rows.map((r) => r.email);
  console.log("Appliquée. Profils par rôle :", after.map((r) => `${r.role}=${r.n}`).join(", "), "| allowlist :", allow.join(", "));
} finally {
  await client.end();
}
