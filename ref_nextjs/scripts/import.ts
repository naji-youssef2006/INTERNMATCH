/**
 * Usage : npm run import:all | import:institutions | import:companies | import:skills | import:evidence-rules
 * Idempotent : relançable sans créer de doublons. Rapport détaillé dans reports/.
 */
import { serviceClient } from "./lib/db";
import {
  importCertificationCatalog, importCompanies, importCustomSkills, importEscoSkills, importEvidenceRules,
  importInstitutions, writeReport,
} from "../src/lib/import/run";
import { summarize, type ImportReport } from "../src/lib/import/report";

const DATA_DIRS = ["data", "seed_data"];
const SEED_DIR = "supabase/seed";

async function main() {
  const target = process.argv[2] ?? "all";
  const db = serviceClient();

  const { error } = await db.from("categories").select("category_id").limit(1);
  if (error) {
    console.error(`Schéma absent ou inaccessible (${error.message}). Appliquez d'abord les migrations.`);
    process.exit(1);
  }

  const reports: ImportReport[] = [];
  const run = (t: string) => target === "all" || target === t;
  if (run("institutions")) reports.push(await importInstitutions(db, DATA_DIRS));
  if (run("companies")) reports.push(await importCompanies(db, DATA_DIRS));
  if (run("skills")) {
    reports.push(await importEscoSkills(db, DATA_DIRS));
    reports.push(await importCustomSkills(db, DATA_DIRS));
  }
  if (run("skills") || run("evidence-rules")) reports.push(await importEvidenceRules(db, SEED_DIR));
  if (run("certifications")) reports.push(await importCertificationCatalog(db, DATA_DIRS));
  if (!reports.length) {
    console.error(`Cible inconnue : ${target}`);
    process.exit(1);
  }

  console.log("Rapport d'import");
  for (const r of reports) console.log("  " + summarize(r));
  console.log(`Détail : ${writeReport(reports)}`);
  if (reports.some((r) => r.errorDetails.some((e) => e.line === null))) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
