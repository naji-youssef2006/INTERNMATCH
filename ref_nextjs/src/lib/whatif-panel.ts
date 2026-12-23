import type { SupabaseClient } from "@supabase/supabase-js";
import { loadSearchData } from "@/lib/profile/server";
import { buildSuggestions, decodeHypothesis, type Hypothesis, type loadWhatIfContext } from "@/lib/whatif";

type Ctx = Awaited<ReturnType<typeof loadWhatIfContext>>;

/** Données du simulateur « Et si... ? » (pistes chiffrées, outils et tâches proposés, catalogue). Lecture seule. */
export async function loadWhatIfPanelData(supabase: SupabaseClient, ctx: Ctx, sim?: string | null) {
  const r = ctx.current;
  const [suggestions, search] = await Promise.all([buildSuggestions(ctx, supabase), loadSearchData(supabase)]);
  const initial: Hypothesis | null = decodeHypothesis(sim ?? undefined);
  const label = new Map(search.skills.map((s) => [s.skill_id, s.label]));
  const L = (k: string) => ctx.rules.labels?.[k] ?? label.get(k) ?? k;
  const missing = r.breakdown.filter((b) => (b.criterion === "required_tool" || b.criterion === "desired_tool") && b.points_obtained < b.points_possible).map((b) => b.key);
  const related = (ctx.rules.projects.relatedTools ?? []).slice(0, 24);
  const injected = initial?.projects.flatMap((p) => p.skills) ?? [];
  const toolIds = [...new Set([...missing, ...injected, ...related])];
  const missingTasks = r.breakdown.filter((b) => b.criterion === "task" && b.points_obtained < b.points_possible).map((b) => b.key);
  const taskIds = [...new Set([...missingTasks, ...(initial?.projects.flatMap((p) => p.tasks) ?? [])])];
  return {
    suggestions,
    initial,
    panel: {
      initial,
      baseScore: r.total,
      suggestions: suggestions.map((s) => ({ id: s.id, title: s.title, gain: s.gain, hypothesis: s.hypothesis })),
      tools: toolIds.map((k) => ({ id: k, label: L(k) })),
      tasks: taskIds.map((k) => ({ id: k, label: L(k) })),
      catalog: search.certifications.map((c) => ({ cert_id: c.cert_id, name: c.name, issuer: c.issuer })),
    },
  };
}
