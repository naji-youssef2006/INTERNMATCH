"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { askAssistant } from "@/app/assistant/actions";
import { TOOL_LABELS_EN } from "@/lib/agent/quick";
import { pageGuide } from "@/lib/agent/guides";
import { ROLE_IDS, ROLE_LABELS, isRoleId, type RoleId } from "@/lib/roles-catalog";
import type { ConversationResult, Suggestion } from "@/lib/agent/conversation";
import { VoiceInput } from "@/components/VoiceInput";
import { appendDictation } from "@/lib/voice";
import { OfferFillCard, ProfileFillCard } from "./FillCards";
import { applyOfferActions, currentOfferDraft, offerFormContext } from "./offerFormBridge";
import { RichText } from "./RichText";

type Audience = "student" | "company" | "guest";
type Msg = { role: "user" | "assistant"; content: string; result?: ConversationResult; applied?: boolean };

export const ROLE_STORE = "pfe-target-role";
export const ROLE_EVENT = "pfe-target-role:change";
const ENGINE: Record<string, { fr: string; en: string }> = {
  local: { fr: "Moteur local déterministe (gratuit)", en: "Local deterministic engine (free)" },
  ollama: { fr: "Reformulé par Ollama (local)", en: "Rephrased by Ollama (local)" },
  gemini: { fr: "Cascade LLM · Gemini", en: "LLM cascade · Gemini" },
  groq: { fr: "Cascade LLM · Groq", en: "LLM cascade · Groq" },
  mistral: { fr: "Cascade LLM · Mistral", en: "LLM cascade · Mistral" },
  openrouter: { fr: "Cascade LLM · OpenRouter", en: "LLM cascade · OpenRouter" },
};
/** Infobulle du moteur : fournisseur de la cascade LLM, ou motif court du repli local. */
export function engineTitle(engine: string, reason: string | null | undefined, lang: "fr" | "en"): string {
  if (engine !== "local") return lang === "en" ? `Answer written by the LLM cascade (provider: ${ENGINE[engine]?.en.replace("LLM cascade · ", "") ?? engine})` : `Réponse rédigée par la cascade LLM (fournisseur : ${ENGINE[engine]?.fr.replace("Cascade LLM · ", "") ?? engine})`;
  if (reason) return lang === "en" ? `Local fallback: ${reason}` : `Repli local : ${reason}`;
  return lang === "en" ? "Local answer: no LLM call was needed" : "Réponse locale : aucun appel LLM nécessaire";
}

/** Poste visé partagé entre le coach, la page et l'assistant flottant. */
export function useTargetRole(initial: RoleId | null = null): [RoleId | null, (r: RoleId | null) => void] {
  const [role, setRoleState] = useState<RoleId | null>(initial);
  useEffect(() => {
    if (!initial) {
      const saved = localStorage.getItem(ROLE_STORE);
      if (isRoleId(saved)) setRoleState(saved);
    } else localStorage.setItem(ROLE_STORE, initial);
    const on = (e: Event) => setRoleState((e as CustomEvent<RoleId | null>).detail);
    window.addEventListener(ROLE_EVENT, on);
    return () => window.removeEventListener(ROLE_EVENT, on);
  }, [initial]);
  const set = useCallback((r: RoleId | null) => {
    setRoleState(r);
    if (r) localStorage.setItem(ROLE_STORE, r);
    else localStorage.removeItem(ROLE_STORE);
    window.dispatchEvent(new CustomEvent(ROLE_EVENT, { detail: r }));
  }, []);
  return [role, set];
}

/**
 * Dialogue avec l'assistant : mémoire multi-tours (sessionStorage), suggestions cliquables, actions directes,
 * badges des outils exécutés. `syncRoleToUrl` : la page de recommandations suit le poste choisi dans la conversation.
 */
export function ChatPanel({ audience, pathname, initialRole = null, syncRoleToUrl = false, compact = false }: {
  audience: Audience; pathname: string; initialRole?: RoleId | null; syncRoleToUrl?: boolean; compact?: boolean;
}) {
  const router = useRouter();
  const storeKey = `pfe-chat:${audience}`;
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [role, setRole] = useTargetRole(initialRole);
  const endRef = useRef<HTMLDivElement>(null);
  const lastResult = [...messages].reverse().find((m) => m.result)?.result ?? null;
  // Mémoire de session : dernier projet inspecté (fiche d'analyse), rejoué à chaque tour pour éviter de tout relire.
  const lastProjectRaw = [...messages].reverse().find((m) => m.result?.project !== undefined)?.result?.project ?? null;
  // « × Quitter » : le projet reste mémorisé dans la conversation mais n'est plus rejoué au serveur (session projet terminée).
  const [quitRepo, setQuitRepo] = useState<string | null>(null);
  const lastProject = lastProjectRaw && lastProjectRaw.repo !== quitRepo ? lastProjectRaw : null;
  // Langue du navigateur lue après hydratation (évite un écart serveur / client).
  const [navLang, setNavLang] = useState<"fr" | "en">("fr");
  useEffect(() => setNavLang(navigator.language?.toLowerCase().startsWith("en") ? "en" : "fr"), []);
  const lang = lastResult?.lang ?? navLang;

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storeKey) ?? "[]");
      if (Array.isArray(saved)) setMessages(saved.slice(-20));
    } catch { /* conversation illisible : ignorée */ }
  }, [storeKey]);
  useEffect(() => {
    sessionStorage.setItem(storeKey, JSON.stringify(messages.slice(-20)));
    endRef.current?.scrollIntoView({ block: "nearest" });
  }, [messages, storeKey]);

  const send = (text: string) => {
    const message = text.trim();
    if (!message || pending) return;
    setInput("");
    setError(null);
    const history = messages.slice(-8).map((m) => ({ role: m.role, content: m.content }));
    setMessages((ms) => [...ms, { role: "user", content: message }]);
    start(async () => {
      const offerDraft = audience === "company" ? currentOfferDraft(pathname) : undefined;
      const r = await askAssistant({ message, history, targetRole: role, pathname, offerDraft, project: audience === "student" ? lastProject : undefined }).catch(() => ({ error: "Connexion interrompue : réessayez." }));
      if ("error" in r) {
        setError(r.error);
        return;
      }
      // Mémoire : titre (repère du mode entretien), résumé (question en cours) puis début du contenu long.
      const content = [r.answer.title, r.answer.summary, ...r.answer.sections.map((s) => `${s.heading}: ${s.bullets.slice(0, 2).join(" ")}`), r.answer.body ?? ""].join("\n").slice(0, 1500);
      // Assistant RH : actions appliquées directement au brouillon du formulaire ouvert (relecture avant enregistrement).
      let applied = false;
      if (audience === "company" && r.formActions?.length) {
        const onForm = Boolean(offerFormContext(pathname));
        const acts = onForm ? r.formActions : r.formActions.filter((a) => a.type !== "fill");
        if (acts.length) {
          const { navigateTo } = applyOfferActions(acts, pathname);
          applied = true;
          if (navigateTo) router.push(navigateTo);
        }
      }
      if (r.project !== undefined) setQuitRepo(null);
      setMessages((ms) => [...ms, { role: "assistant", content, result: r, applied }]);
      if (audience === "student" && r.targetRole !== role) {
        setRole(r.targetRole);
        if (syncRoleToUrl) router.replace(r.targetRole ? `/student/recommendations?role=${r.targetRole}` : "/student/recommendations", { scroll: false });
      }
    });
  };
  const pickRole = (id: RoleId) => send(lang === "en" ? `I'm targeting a ${ROLE_LABELS[id].en} PFE` : `Je vise un PFE ${ROLE_LABELS[id].fr}`);
  const reset = () => {
    setMessages([]);
    sessionStorage.removeItem(storeKey);
  };

  const guide = pageGuide(pathname, lang);
  const chips: Suggestion[] = lastResult?.suggestions ?? [];

  return (
    <div className={`flex min-h-0 flex-col ${compact ? "h-full" : ""}`} data-testid="chat">
      {audience === "student" && (
        <div className="mb-3 space-y-1.5">
          <p className="text-xs font-medium text-slate-500">{lang === "en" ? "Your target PFE position" : "Ton poste PFE visé"}</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Poste PFE visé">
            {ROLE_IDS.map((id) => (
              <button key={id} type="button" disabled={pending} onClick={() => pickRole(id)} aria-pressed={role === id}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition ${role === id ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-slate-300"}`}>
                {ROLE_LABELS[id][lang]}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={`min-h-0 flex-1 space-y-3 overflow-y-auto rounded-xl bg-slate-50 p-3 ${compact ? "" : "max-h-[32rem]"}`} aria-live="polite">
        {!messages.length && (
          <div className="space-y-2 text-sm text-slate-700">
            <p className="font-medium text-slate-900">
              {audience === "student"
                ? (lang === "en" ? "Hi! Tell me your target PFE position, describe your skills and projects to fill your profile, or ask me anything." : "Bonjour ! Dis-moi quel poste PFE tu vises, décris tes compétences et projets pour remplir ton profil, ou pose-moi une question.")
                : audience === "company"
                  ? (lang === "en" ? "Hello! Describe or dictate an offer to pre-fill it, or ask me to review your offers." : "Bonjour ! Décrivez ou dictez une offre pour la pré-remplir, ou demandez-moi le bilan de vos offres.")
                  : (lang === "en" ? "Hello! Ask me how PFE-MATCH works." : "Bonjour ! Demandez-moi comment fonctionne PFE-MATCH.")}
            </p>
            {guide && (
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <p className="eyebrow mb-1">{lang === "en" ? `On this page: ${guide.title}` : `Sur cette page : ${guide.title}`}</p>
                <ul className="list-disc space-y-0.5 pl-5 text-xs">{guide.steps.map((s) => <li key={s}>{s}</li>)}</ul>
              </div>
            )}
          </div>
        )}
        {messages.map((m, i) => m.role === "user" ? (
          <div key={i} className="flex justify-end"><p className="max-w-[85%] rounded-2xl rounded-br-sm bg-slate-900 px-3 py-2 text-sm text-white">{m.content}</p></div>
        ) : m.result ? (
          <article key={i} className="max-w-[95%] space-y-2 rounded-2xl rounded-bl-sm border border-slate-200 bg-white p-3 text-sm" data-testid="coach-answer">
            <p className="font-semibold text-slate-900">{m.result.answer.title}</p>
            {m.result.answer.body
              ? <RichText text={m.result.answer.body} />
              : <p className="text-slate-800">{m.result.answer.summary}</p>}
            {m.result.answer.sections.map((s) => (
              <details key={s.heading} open={!compact || m.result!.answer.sections.length <= 2}>
                <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-slate-500">{s.heading}</summary>
                <ul className="mt-1 list-disc space-y-1 pl-5">{s.bullets.map((b) => <li key={b}>{b}</li>)}</ul>
              </details>
            ))}
            {m.result.answer.actions.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {m.result.answer.actions.map((a) => <Link key={a.href} href={a.href} className="btn btn-primary btn-sm">{a.label}</Link>)}
              </div>
            )}
            {audience === "student" && m.result.profileFill && <ProfileFillCard fill={m.result.profileFill} lang={m.result.lang} />}
            {audience === "company" && m.result.offerFill && !m.applied && <OfferFillCard draft={m.result.offerFill} lang={m.result.lang} />}
            {m.applied && (
              <p className="rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800" data-testid="form-applied">
                ✓ {m.result.lang === "en" ? "Applied to the form: review, then save the step." : "Appliqué au formulaire : relisez, puis enregistrez l'étape."}
              </p>
            )}
            {m.result.tools.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 border-t border-slate-100 pt-2 text-[11px]" data-testid="coach-tools">
                {m.result.tools.map((t, j) => (
                  <span key={`${t.id}-${j}`} className={`badge ${t.ok ? "badge-green" : "badge-red"}`} title={t.detail}>
                    {t.ok ? "✓" : "✗"} {m.result!.lang === "en" && t.id !== "groq" && t.id !== "inspector" ? TOOL_LABELS_EN[t.id] : t.label} · {t.ms} ms
                  </span>
                ))}
                <span className={m.result.engine === "local" && m.result.fallbackReason ? "cursor-help text-amber-600" : "cursor-help text-slate-400"} title={engineTitle(m.result.engine, m.result.fallbackReason, m.result.lang)} data-testid="coach-engine">
                  {m.result.totalMs} ms · {ENGINE[m.result.engine]?.[m.result.lang] ?? m.result.engine}{m.result.engine === "local" && m.result.fallbackReason ? " ⚠" : ""}
                </span>
              </div>
            )}
          </article>
        ) : null)}
        {pending && (
          <div className="flex items-center gap-1 px-1" aria-label="Réflexion en cours">
            {[0, 1, 2].map((d) => <span key={d} className="h-2 w-2 animate-bounce rounded-full bg-slate-400" style={{ animationDelay: `${d * 120}ms` }} />)}
          </div>
        )}
        {error && <p role="alert" className="alert alert-error">{error}</p>}
        <div ref={endRef} />
      </div>

      {audience === "student" && lastProject && (
        <div className="mt-2 flex items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-1.5 text-xs text-brand-700" data-testid="active-project">
          <span className="truncate font-medium">{lang === "en" ? "Active project" : "Projet actif"} : {lastProject.repo}</span>
          <button type="button" onClick={() => setQuitRepo(lastProject.repo)} className="ml-auto shrink-0 rounded-full px-2 py-0.5 font-semibold hover:bg-brand-100" aria-label={lang === "en" ? `Quit project ${lastProject.repo}` : `Quitter le projet ${lastProject.repo}`}>
            × {lang === "en" ? "Quit" : "Quitter"}
          </button>
        </div>
      )}
      {audience === "student" && (
        <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={lang === "en" ? "Project quick actions" : "Actions rapides projet"} data-testid="project-actions">
          <button type="button" disabled={pending} onClick={() => send(lang === "en" ? "Analyze my GitHub repo" : "Analyse mon dépôt GitHub")} className="rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs font-medium text-brand-700 hover:border-brand-500">
            {lang === "en" ? "Analyze my GitHub repo" : "Analyser mon dépôt GitHub"}
          </button>
          <button type="button" disabled={pending} onClick={() => send(lang === "en" ? "Simulate a technical interview on my GitHub repo" : "Simule un entretien technique sur mon dépôt GitHub")} className="rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs font-medium text-brand-700 hover:border-brand-500">
            {lang === "en" ? "Simulate a technical interview on my project" : "Simuler un entretien technique sur mon projet"}
          </button>
        </div>
      )}
      {chips.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {chips.map((c) => (
            <button key={c.message} type="button" disabled={pending} onClick={() => send(c.message)} className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-700 hover:border-brand-500 hover:text-brand-700">
              {c.label}
            </button>
          ))}
        </div>
      )}
      <form className="mt-2 space-y-1.5" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <div className="flex items-end gap-2">
          <textarea className="input max-h-40 min-h-[2.5rem] resize-none" rows={input.length > 90 || input.includes("\n") ? 4 : 1} value={input} maxLength={4000}
            onChange={(e) => setInput(e.target.value)} aria-label="Message à l'assistant"
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(input); } }}
            placeholder={audience === "company"
              ? (lang === "en" ? "Ask, or describe/dictate an offer to pre-fill it" : "Posez une question, ou décrivez / dictez une offre pour la pré-remplir")
              : audience === "student"
                ? (lang === "en" ? "Ask, or tell me your skills and projects to fill your profile" : "Pose ta question, ou décris tes compétences et projets pour remplir ton profil")
                : (lang === "en" ? "Ask anything" : "Posez votre question")} />
          <button className="btn btn-primary shrink-0" disabled={pending || !input.trim()}>{pending ? "…" : lang === "en" ? "Send" : "Envoyer"}</button>
        </div>
        {audience !== "guest" && <VoiceInput compact lang={lang} label={lang === "en" ? "Dictate" : "Dicter"} onText={(t) => setInput((v) => appendDictation(v, t))} />}
      </form>
      {messages.length > 0 && <button type="button" onClick={reset} className="mt-1 self-start text-xs text-slate-500 hover:text-slate-900">{lang === "en" ? "New conversation" : "Nouvelle conversation"}</button>}
    </div>
  );
}
