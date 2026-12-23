"use client";

import { useEffect, useRef, useState } from "react";
import { FATAL_SPEECH_ERRORS, newFinalText, speechErrorMessage, speechLang } from "@/lib/voice";

type ResultList = ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: { resultIndex: number; results: ResultList }) => void) | null;
  onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null; onstart: (() => void) | null;
};
type Ctor = new () => Recognition;
const getCtor = (): Ctor | null => {
  const w = window as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};
const MAX_RESTARTS = 30;

/**
 * Dictée vocale (Web Speech API) : texte intermédiaire affiché en direct, seuls les morceaux finaux sont transmis
 * à `onText`. Relance automatique après un silence (Chrome coupe la reconnaissance continue), anti-doublon
 * (Chrome Android), messages d'erreur précis. Le site autorise le micro (Permissions-Policy microphone=(self)).
 */
export function VoiceInput({ onText, onStop, lang, label = "Dicter", compact = false }: {
  onText: (t: string) => void; onStop?: () => void; lang?: string; label?: string; compact?: boolean;
}) {
  const [status, setStatus] = useState<"unknown" | "unsupported" | "insecure" | "ready">("unknown");
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const want = useRef(false);
  const restarts = useRef(0);
  const lastFinal = useRef("");
  const cb = useRef({ onText, onStop });
  cb.current = { onText, onStop };

  useEffect(() => {
    if (!getCtor()) setStatus("unsupported");
    else if (!window.isSecureContext) setStatus("insecure");
    else setStatus("ready");
    return () => {
      want.current = false;
      rec.current?.abort();
    };
  }, []);

  const finish = () => {
    want.current = false;
    setListening(false);
    setInterim("");
    cb.current.onStop?.();
  };

  const launch = () => {
    const C = getCtor();
    if (!C) return;
    const r = new C();
    r.lang = speechLang(lang ?? (typeof document !== "undefined" ? document.documentElement.lang : null));
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;
    r.onstart = () => setListening(true);
    r.onresult = (e) => {
      let live = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        const text = res[0]?.transcript ?? "";
        if (res.isFinal) {
          const fresh = newFinalText(lastFinal.current, text);
          if (fresh) {
            cb.current.onText(fresh);
            lastFinal.current = `${lastFinal.current} ${fresh}`.trim().slice(-500);
          }
        } else live += text;
      }
      setInterim(live.trim());
    };
    r.onerror = (e) => {
      const msg = speechErrorMessage(e.error);
      if (msg) setError(msg);
      if (FATAL_SPEECH_ERRORS.has(e.error)) want.current = false;
    };
    r.onend = () => {
      setInterim("");
      // Coupure après un silence : relance tant que l'utilisateur n'a pas cliqué sur « Arrêter ».
      if (want.current && restarts.current < MAX_RESTARTS) {
        restarts.current++;
        try {
          r.start();
          return;
        } catch { /* relance impossible : arrêt propre ci-dessous */ }
      }
      finish();
    };
    rec.current = r;
    try {
      r.start();
    } catch {
      setError("Impossible de démarrer la dictée : réessaie dans un instant.");
      finish();
    }
  };

  const toggle = () => {
    if (listening || want.current) {
      want.current = false;
      rec.current?.stop();
      return;
    }
    setError(null);
    restarts.current = 0;
    lastFinal.current = "";
    want.current = true;
    launch();
  };

  if (status === "unsupported") {
    return <p className="text-xs text-slate-500">Dictée non disponible sur ce navigateur (utilise Chrome, Edge ou Safari) : saisis ou colle le texte.</p>;
  }
  if (status === "insecure") {
    return <p className="text-xs text-slate-500">Dictée disponible uniquement en HTTPS (ou sur localhost).</p>;
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="voice-input">
      <button type="button" onClick={toggle} disabled={status !== "ready"} aria-pressed={listening}
        aria-label={listening ? "Arrêter la dictée" : "Dicter au micro"}
        className={`btn btn-sm shrink-0 ${listening ? "btn-danger" : "btn-secondary"}`}>
        {listening ? (
          <><span className="h-2 w-2 animate-pulse rounded-full bg-white" aria-hidden /> {compact ? "Stop" : "Arrêter la dictée"}</>
        ) : (
          <><svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>{compact ? null : ` ${label}`}</>
        )}
      </button>
      {listening && <span className="min-w-0 truncate text-xs text-slate-500" aria-live="polite">{interim || "Je t'écoute..."}</span>}
      {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
    </div>
  );
}
