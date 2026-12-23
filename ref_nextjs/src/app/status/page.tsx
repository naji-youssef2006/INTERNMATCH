import { createClient } from "@supabase/supabase-js";
import { envPresence, getPublicEnv, isVerificationEnabled } from "@/lib/env";

export const dynamic = "force-dynamic";

type Check = { label: string; ok: boolean; detail: string };

async function runChecks(): Promise<Check[]> {
  const checks: Check[] = [];
  let env;
  try {
    env = getPublicEnv();
    checks.push({ label: "Variables publiques Supabase", ok: true, detail: "présentes" });
  } catch (e) {
    checks.push({ label: "Variables publiques Supabase", ok: false, detail: (e as Error).message });
    return checks;
  }

  // Requête anonyme (clé publique) : prouve la connexion à l'API et la présence du schéma.
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false },
  });
  const started = Date.now();
  // GET (pas HEAD) : une table absente doit remonter une erreur.
  const { count, error } = await supabase.from("categories").select("category_id", { count: "exact" }).limit(1);
  const ms = Date.now() - started;

  if (error) {
    const missingSchema = error.code === "PGRST205" || error.code === "42P01";
    checks.push({
      label: "Connexion à la base",
      ok: missingSchema,
      detail: missingSchema ? `API joignable (${ms} ms)` : `${error.code ?? ""} ${error.message}`,
    });
    checks.push({
      label: "Schéma PFE-MATCH",
      ok: false,
      detail: missingSchema ? "tables absentes : appliquer les migrations" : "non vérifiable",
    });
  } else {
    checks.push({ label: "Connexion à la base", ok: true, detail: `OK (${ms} ms)` });
    checks.push({
      label: "Schéma PFE-MATCH",
      ok: (count ?? 0) === 12,
      detail: `${count ?? 0} catégories sur 12 attendues`,
    });
  }
  return checks;
}

export default async function StatusPage() {
  const checks = await runChecks();
  const presence = envPresence();

  return (
    <div className="space-y-6">
      <h1 className="page-title">État de l&apos;application</h1>
      <table className="w-full border bg-white text-sm">
        <tbody>
          {checks.map((c) => (
            <tr key={c.label} className="border-b">
              <td className="p-2">{c.ok ? "✅" : "❌"}</td>
              <td className="p-2 font-medium">{c.label}</td>
              <td className="p-2 text-slate-600" data-testid={c.label}>
                {c.detail}
              </td>
            </tr>
          ))}
          <tr className="border-b">
            <td className="p-2">ℹ️</td>
            <td className="p-2 font-medium">Vérification des preuves</td>
            <td className="p-2 text-slate-600">
              {isVerificationEnabled() ? "activée" : "désactivée (mode test)"}
            </td>
          </tr>
        </tbody>
      </table>
      <div>
        <h2 className="section-title mb-3">Variables d&apos;environnement (présence seulement)</h2>
        <ul className="text-sm">
          {Object.entries(presence).map(([k, v]) => (
            <li key={k}>
              {v ? "✅" : "⚠️"} {k}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
