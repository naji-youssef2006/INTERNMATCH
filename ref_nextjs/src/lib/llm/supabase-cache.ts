import type { SupabaseClient } from "@supabase/supabase-js";
import type { LlmCacheStore } from "./run";

/** Cache LLM persistant (table llm_cache, accessible uniquement avec la clé service). */
export function supabaseLlmCache(admin: SupabaseClient): LlmCacheStore {
  return {
    async get(key) {
      const { data } = await admin.from("llm_cache").select("output").eq("cache_key", key).maybeSingle();
      return data ? data.output : undefined;
    },
    async set(key, functionName, output) {
      await admin
        .from("llm_cache")
        .upsert({ cache_key: key, function_name: functionName, output }, { onConflict: "cache_key", ignoreDuplicates: true });
    },
  };
}
