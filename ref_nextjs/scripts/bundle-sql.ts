/** Concatène migrations + seeds dans supabase/bundle.sql, à coller dans le SQL Editor de Supabase. */
import fs from "node:fs";
import path from "node:path";

const parts: string[] = [];
for (const dir of ["supabase/migrations", "supabase/seed"]) {
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    parts.push(`-- >>> ${dir}/${f}\n${fs.readFileSync(path.join(dir, f), "utf8")}`);
  }
}
parts.push("notify pgrst, 'reload schema';");
fs.writeFileSync("supabase/bundle.sql", parts.join("\n\n"), "utf8");
console.log("supabase/bundle.sql écrit (" + parts.length + " blocs).");
