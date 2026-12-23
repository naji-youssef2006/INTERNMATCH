/** Vérifie la connexion et compte les lignes des tables principales (clé service, serveur). */
import { serviceClient } from "./lib/db";

const TABLES = [
  "categories", "mission_taxonomy", "task_taxonomy", "app_config", "institutions", "companies",
  "skills", "skill_aliases", "skill_evidence_rules", "profiles", "consents",
];

async function main() {
  const db = serviceClient();
  let ok = true;
  for (const t of TABLES) {
    // GET (pas HEAD) : une table absente doit remonter une erreur.
    const { count, error } = await db.from(t).select("*", { count: "exact" }).limit(1);
    if (error) ok = false;
    console.log(`${error ? "✗" : "✓"} ${t.padEnd(22)} ${error ? error.message : count}`);
  }
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
