import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    environment: "node",
    // Tests d'intégration contre Supabase exécutés en parallèle : marge pour la latence réseau.
    testTimeout: 120_000,
    hookTimeout: 180_000,
  },
});
