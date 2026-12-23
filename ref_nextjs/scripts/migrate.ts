/**
 * Applique supabase/migrations/*.sql puis supabase/seed/*.sql via une connexion Postgres directe.
 * Requiert SUPABASE_DB_URL (Dashboard Supabase > Connect > connection string). Idempotent.
 * Les migrations déjà appliquées sont mémorisées dans le schéma privé pfe_meta (non exposé par l'API).
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

const url = process.env.SUPABASE_DB_URL;
if (!url) {
  console.error("SUPABASE_DB_URL manquante. Alternative : npm run db:bundle puis coller supabase/bundle.sql dans le SQL Editor.");
  process.exit(1);
}

const list = (dir: string) =>
  fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().map((f) => path.join(dir, f));

async function main() {
  const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    await client.query("create schema if not exists pfe_meta; revoke all on schema pfe_meta from public;");
    await client.query("create table if not exists pfe_meta.migrations (name text primary key, applied_at timestamptz default now())");
    const done = new Set((await client.query("select name from pfe_meta.migrations")).rows.map((r) => r.name));

    for (const file of list("supabase/migrations")) {
      const name = path.basename(file);
      if (done.has(name)) {
        console.log(`= ${name} (déjà appliquée)`);
        continue;
      }
      await client.query("begin");
      try {
        await client.query(fs.readFileSync(file, "utf8"));
        await client.query("insert into pfe_meta.migrations(name) values ($1)", [name]);
        await client.query("commit");
        console.log(`+ ${name}`);
      } catch (e) {
        await client.query("rollback");
        throw new Error(`${name} : ${(e as Error).message}`);
      }
    }
    // Les seeds sont idempotents : rejoués à chaque fois.
    for (const file of list("supabase/seed")) {
      await client.query(fs.readFileSync(file, "utf8"));
      console.log(`~ seed ${path.basename(file)}`);
    }
    await client.query("notify pgrst, 'reload schema'");
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
