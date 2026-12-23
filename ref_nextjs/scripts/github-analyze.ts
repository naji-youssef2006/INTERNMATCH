/**
 * Outil de diagnostic : npm run github:analyze -- https://github.com/owner/repo
 * Utilise les règles de la base si elles existent, sinon supabase/seed/skill_evidence_rules.csv.
 * N'écrit rien en base.
 */
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import { analyzeRepository } from "../src/lib/github/analyze";
import type { EvidenceRule } from "../src/lib/github/detect";
import { createGitHubApi } from "../src/lib/github/octokit";
import { readCsv } from "../src/lib/import/run";

async function loadRules(): Promise<EvidenceRule[]> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (url && key) {
    const { data } = await createClient(url, key).from("skill_evidence_rules").select("skill_id, signal_type, pattern, strength");
    if (data?.length) return data.map((r) => ({ ...r, strength: Number(r.strength) })) as EvidenceRule[];
  }
  return readCsv("supabase/seed/skill_evidence_rules.csv").map((r) => ({
    skill_id: r.skill_label, signal_type: r.signal_type as EvidenceRule["signal_type"],
    pattern: r.pattern, strength: Number(r.strength),
  }));
}

async function main() {
  const url = process.argv[2];
  if (!url) {
    console.error("Usage : npm run github:analyze -- <url GitHub>");
    process.exit(1);
  }
  const result = await analyzeRepository(url, createGitHubApi(), await loadRules());
  console.log(`statut : ${result.status}${result.meta.error ? ` (${result.meta.error})` : ""}`);
  for (const e of result.evidence) console.log(`  ✓ ${e.skill_id.padEnd(24)} ${e.signal_detail}`);
  console.log(JSON.stringify({ ...result.meta, languages: Object.keys(result.meta.languages ?? {}) }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
