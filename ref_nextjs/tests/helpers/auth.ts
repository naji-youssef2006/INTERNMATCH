/**
 * Connexion des comptes de test malgré les limites de Supabase Auth (vérification OTP et connexion par mot de passe,
 * chacune limitée par IP) : on alterne les deux méthodes et on attend si les deux sont saturées.
 * Échec explicite après ~150 s : un test ne continue jamais avec un client non connecté.
 */
import "dotenv/config";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const admin = process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  : null;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isRate = (m?: string) => /rate limit|too many/i.test(m ?? "");

export async function signInRetry(client: SupabaseClient, creds: { email: string; password: string }) {
  const deadline = Date.now() + 150_000;
  let lastError = "inconnue";
  for (let i = 0; Date.now() < deadline; i++) {
    if (admin) {
      const { data } = await admin.auth.admin.generateLink({ type: "magiclink", email: creds.email });
      const token = data?.properties?.hashed_token;
      if (token) {
        const r = await client.auth.verifyOtp({ token_hash: token, type: "magiclink" });
        if (!r.error) return r;
        lastError = r.error.message;
        if (!isRate(r.error.message)) {
          const p = await client.auth.signInWithPassword(creds);
          if (!p.error) return p;
          lastError = p.error.message;
        }
      }
    }
    const p = await client.auth.signInWithPassword(creds);
    if (!p.error) return p;
    lastError = p.error.message;
    if (!isRate(p.error.message) && !isRate(lastError)) break;
    await sleep(Math.min(15_000, 2_000 * 2 ** Math.min(i, 3)) + Math.floor(Math.random() * 1_000));
  }
  throw new Error(`Connexion du compte de test impossible (${creds.email}) : ${lastError}`);
}
