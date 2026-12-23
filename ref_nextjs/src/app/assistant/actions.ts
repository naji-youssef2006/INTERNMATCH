"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getSessionProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRateLimit } from "@/lib/rate-limit";
import { createAgentTools } from "@/lib/agent/tools";
import { createCompanyTools } from "@/lib/agent/company";
import { runConversation, type ConversationResult, type RagFailure, type RagGeneration, type RagQuery } from "@/lib/agent/conversation";
import { classifyIntent } from "@/lib/agent/intent";
import { describeAttempts, llmStatus, type ProviderAttempt } from "@/lib/ai/llm";
import { LLM_BUDGET } from "@/config/ai";
import { retrieveRagContext } from "@/lib/agent/rag-retriever";
import { generateRag, groqConfigured } from "@/lib/agent/groq-client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cachedPrefillDictionary } from "@/lib/prefill/dictionary";
import { looksLikeProfileStatement, parseProfileMessage } from "@/lib/prefill/chat";
import { looksLikeOfferDescription, offerDraftSchema } from "@/lib/prefill/offer";
import { extractOfferDraft } from "@/lib/prefill/offer-ai";
import { interpretOfferCommand } from "@/lib/agent/offer-actions";
import { marketStats, parseOfferQuery, searchOffers } from "@/lib/agent/offer-search";
import { buildMentorFacts, mentorReply, projectTurn } from "@/lib/agent/mentor";
import { projectSessionSchema } from "@/lib/agent/project-inspector";
import { loadOfferContexts } from "@/lib/recommendations";
import { freeLlmFromEnv, rephraseSummary } from "@/lib/agent/rephrase";
import { ROLE_IDS } from "@/lib/roles-catalog";
import { encodeHypothesis } from "@/lib/whatif";

const inputSchema = z.object({
  message: z.string().trim().min(1, "Message vide.").max(4000, "Message trop long (4000 caractères maximum)."),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4000) })).max(12).default([]),
  targetRole: z.enum(ROLE_IDS as [string, ...string[]]).nullable().default(null),
  pathname: z.string().max(200).nullable().default(null),
  /** Brouillon du formulaire d'offre en cours (recruteur), revalidé ; ignoré s'il est invalide. */
  offerDraft: offerDraftSchema.nullable().optional().catch(undefined),
  /** Projet déjà inspecté (mémoire de session rejouée par le client), revalidé ; ignoré s'il est invalide. */
  project: projectSessionSchema.nullable().optional().catch(null),
});

/** Journal serveur d'un tour : durée, moteur, routage, raison exacte d'un repli local et temps non attribué à un outil. */
function logTurn(r: ConversationResult) {
  const traced = r.tools.reduce((sum, t) => sum + t.ms, 0);
  const route = r.routing ? ` · routage=${r.routing.intent}(${r.routing.confidence.toFixed(2)},${r.routing.source}${r.routing.provider ? `:${r.routing.provider}` : ""})→${r.routing.route}` : "";
  const fallback = r.engine === "local" && r.fallbackReason ? ` · repli local : ${r.fallbackReason}` : "";
  console.info(`[assistant] ${r.kind} ${r.totalMs} ms · moteur=${r.engine}${route}${fallback} · outils : ${r.tools.map((t) => `${t.label} ${t.ms} ms${t.ok ? "" : " ✗"}`).join(", ") || "aucun"} · hors outils : ${Math.max(0, r.totalMs - traced)} ms`);
}

/**
 * Assistant de la plateforme (étudiant, recruteur, visiteur) : lecture seule, session et RLS de l'utilisateur.
 * L'étudiant obtient le Coach PFE complet, le recruteur ses données RH agrégées, le visiteur le guide et la FAQ.
 */
export async function askAssistant(raw: unknown): Promise<ConversationResult | { error: string }> {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Message invalide." };
  const input = { ...parsed.data, history: parsed.data.history.map((m) => ({ role: m.role, content: m.content.slice(0, 1500) })).slice(-8) };
  const profile = await getSessionProfile().catch(() => null);
  const key = profile ? `assistant:${profile.id}` : `assistant:guest:${(await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local"}`;
  if (!checkRateLimit(key, profile ? 120 : 40, 60 * 60 * 1000)) return { error: "Trop de messages en peu de temps : réessayez dans quelques minutes." };

  // Sans candidature : simulation sur tout le marché (aucune candidature requise).
  const simHref = (h: Parameters<typeof encodeHypothesis>[0], appId: string | null) => (appId ? `/student/applications/${appId}?sim=${encodeHypothesis(h)}#whatif` : `/student/simulator?sim=${encodeHypothesis(h)}`);
  const rephrase = (text: string) => rephraseSummary(text, freeLlmFromEnv());
  // RAG + Groq : contexte récupéré sous la session RLS de l'utilisateur, puis rédaction ancrée ; null => moteur local.
  const ragFor = (who: { id: string; role: string; companyId?: string | null } | null, db?: SupabaseClient, admin?: SupabaseClient) =>
    groqConfigured() ? async (q: RagQuery): Promise<RagGeneration | RagFailure> => {
      const t0 = performance.now();
      // Aucun fournisseur utilisable (clé absente, pauses, modèles en 404) : inutile de charger le contexte RAG, qui serait jeté.
      const status = llmStatus();
      if (!status.available) return { failure: { ms: 0, reason: status.reason ?? "aucun fournisseur LLM utilisable" } };
      const ragContext = await retrieveRagContext({ db, admin, profile: who, audience: q.audience, message: q.message, history: q.history, pathname: q.pathname, targetRole: q.targetRole, lang: q.lang });
      const retrievalMs = Math.round(performance.now() - t0);
      const t = performance.now();
      const sink: ProviderAttempt[] = [];
      // Cascade partagée (Gemini → Groq → Mistral → OpenRouter, pauses actives), budget de temps borné ; échec => moteur local avec motif exact.
      const r = await generateRag({ message: q.message, history: q.history, ragContext, lang: q.lang }, { deadlineMs: LLM_BUDGET.ragDeadlineMs, skipPaused: true, attemptsSink: sink });
      const ms = Math.round(performance.now() - t);
      if (!r) return { failure: { ms: retrievalMs + ms, reason: `${describeAttempts(sink) || "réponse rejetée par la validation"} (contexte RAG ${retrievalMs} ms, LLM ${ms} ms)` } };
      return { answer: r.answer, trace: ragContext.trace, ms, engine: r.provider, retrievalMs };
    } : undefined;
  try {
    if (profile?.role === "student" && profile.hasConsented) {
      const db = await createClient();
      const admin = createAdminClient();
      let marketP: ReturnType<typeof loadOfferContexts> | null = null;
      const market = () => (marketP ??= loadOfferContexts(db, profile.id, { openOnly: true }));
      const result = await runConversation({ ...input, targetRole: input.targetRole as never, audience: "student" }, {
        // Routage sémantique : classifieur LLM structuré (timeout court, budget borné) avec repli local déterministe.
        classify: (q) => classifyIntent(q),
        makeTools: (role) => createAgentTools({ db, admin, studentId: profile.id, role }), simHref, rephrase,
        // Test rapide avant de charger le dictionnaire (public, mis en cache) : seulement si le message décrit le profil.
        extractProfile: async (m) => (looksLikeProfileStatement(m) ? parseProfileMessage(m, await cachedPrefillDictionary(db)) : null),
        // Offres réelles publiées et ouvertes, lues sous la session de l'étudiant (RLS : données publiques d'offres).
        // Mentor : faits réels (offres publiées, écarts de l'étudiant) injectés dans PLATFORM_FACTS.
        mentor: async (q) => {
          const [ctx, dict] = await Promise.all([market(), cachedPrefillDictionary(db)]);
          const facts = buildMentorFacts(ctx.offers, q.message, { cities: dict.cities, skills: dict.skills }, q.targetRole);
          return mentorReply({ kind: q.kind, message: q.message, history: q.history, lang: q.lang, facts });
        },
        // Inspection de dépôt (URL, lien d'un projet du profil, code collé) puis explication / entretien sur le vrai code.
        project: (q) => projectTurn(q, {
          profileUrls: async () => {
            const { data } = await db.from("student_projects").select("source_url").eq("student_id", profile.id).not("source_url", "is", null).limit(20);
            return (data ?? []).map((r) => r.source_url as string);
          },
          // Nom de projet sans URL : résolu via student_projects.source_url puis les dépôts publics du compte GitHub.
          githubUsername: async () => {
            const { data } = await db.from("student_profiles").select("github_username").eq("profile_id", profile.id).maybeSingle();
            return (data?.github_username as string | null | undefined)?.trim().replace(/^@/, "") || null;
          },
          allowFetch: () => checkRateLimit(`inspect:${profile.id}`, 15, 60 * 60 * 1000),
        }),
        marketStats: async (m) => {
          const [ctx, dict] = await Promise.all([market(), cachedPrefillDictionary(db)]);
          return marketStats(ctx.offers, m, { cities: dict.cities, skills: dict.skills });
        },
        searchOffers: async (m) => {
          const [ctx, dict] = await Promise.all([market(), cachedPrefillDictionary(db)]);
          const companies = [...new Set(ctx.offers.map((o) => o.company).filter((c): c is string => Boolean(c)))];
          return searchOffers(ctx.offers, parseOfferQuery(m, { cities: dict.cities, skills: dict.skills, companies }));
        },
        generate: ragFor({ id: profile.id, role: "student" }, db, admin),
      });
      logTurn(result);
      return result;
    }
    if (profile?.role === "company" && profile.hasConsented) {
      const db = await createClient();
      const { data: m } = await db.from("company_members").select("company_id").eq("profile_id", profile.id).limit(1).maybeSingle();
      return await runConversation({ ...input, targetRole: null, audience: "company" }, {
        companyTools: m?.company_id ? createCompanyTools({ db, companyId: m.company_id }) : null, simHref, rephrase,
        // Extraction par Tool Calling (Groq / Gemini avec repli), revalidée ; déterministe si aucun LLM.
        extractOffer: async (msg) => (looksLikeOfferDescription(msg) ? (await extractOfferDraft(msg, await cachedPrefillDictionary(db))).draft : null),
        offerCommand: async (msg) => interpretOfferCommand(msg, await cachedPrefillDictionary(db)),
        offerDraft: input.offerDraft,
        generate: m?.company_id ? ragFor({ id: profile.id, role: "company", companyId: m.company_id }, db) : undefined,
      });
    }
    return await runConversation({ ...input, targetRole: null, audience: "guest" }, { simHref, rephrase, generate: ragFor(null) });
  } catch {
    return { error: "L'assistant est momentanément indisponible. Réessayez." };
  }
}
