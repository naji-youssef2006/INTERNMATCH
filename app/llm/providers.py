"""Fournisseurs LLM (Gemini, Groq, Mistral, OpenRouter) : ordre, modèles, URL, en-têtes, corps et réponses.

Même configuration que `ref_nextjs/src/config/ai.ts`. Les clés passent en en-tête, jamais dans l'URL.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Literal, Mapping
from urllib.parse import quote

ProviderId = Literal["gemini", "groq", "mistral", "openrouter"]
Env = Mapping[str, str]

DEFAULT_PROVIDER_ORDER: tuple[str, ...] = ("gemini", "groq", "mistral", "openrouter")
LLM_TIMEOUT_S = 12.0

COOLDOWN = {
    "rate_limit_ms": 60_000,
    "daily_quota_ms": 60 * 60_000,
    "auth_ms": 10 * 60_000,
    "failure_ms": 20_000,
    "model_missing_ms": 60 * 60_000,
    "max_retry_after_ms": 5 * 60_000,
}


def _env1(v: str | None, default: str) -> str:
    return (v or "").strip() or default


@dataclass(frozen=True)
class ProviderConfig:
    id: str
    label: str
    key_env: str
    api: Literal["openai", "gemini"]
    models: Callable[[Env], list[str]]
    url: Callable[[str], str]
    headers: Callable[[str, Env], dict[str, str]]


def _bearer(key: str, _env: Env) -> dict[str, str]:
    return {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}


PROVIDERS: dict[str, ProviderConfig] = {
    "gemini": ProviderConfig(
        "gemini", "Gemini", "GEMINI_API_KEY", "gemini",
        lambda env: [
            _env1(env.get("GEMINI_MODEL"), "gemini-flash-lite-latest"),
            _env1(env.get("GEMINI_FALLBACK_MODEL"), "gemini-3.1-flash-lite"),
        ],
        lambda m: f"https://generativelanguage.googleapis.com/v1beta/models/{quote(m, safe='')}:generateContent",
        lambda key, _env: {"x-goog-api-key": key, "Content-Type": "application/json"},
    ),
    "groq": ProviderConfig(
        "groq", "Groq", "GROQ_API_KEY", "openai",
        lambda env: [
            _env1(env.get("GROQ_MODEL"), "llama-3.3-70b-versatile"),
            _env1(env.get("GROQ_FALLBACK_MODEL"), "openai/gpt-oss-120b"),
        ],
        lambda _m: "https://api.groq.com/openai/v1/chat/completions",
        _bearer,
    ),
    "mistral": ProviderConfig(
        "mistral", "Mistral", "MISTRAL_API_KEY", "openai",
        lambda env: [
            _env1(env.get("MISTRAL_MODEL"), "mistral-small-latest"),
            _env1(env.get("MISTRAL_FALLBACK_MODEL"), "open-mistral-nemo"),
        ],
        lambda _m: "https://api.mistral.ai/v1/chat/completions",
        _bearer,
    ),
    "openrouter": ProviderConfig(
        "openrouter", "OpenRouter", "OPENROUTER_API_KEY", "openai",
        lambda env: [
            _env1(env.get("OPENROUTER_MODEL"), "meta-llama/llama-3.3-70b-instruct:free"),
            _env1(env.get("OPENROUTER_FALLBACK_MODEL"), "google/gemma-3-27b-it:free"),
        ],
        lambda _m: "https://openrouter.ai/api/v1/chat/completions",
        lambda key, env: {
            **_bearer(key, env),
            # Référent d'attribution : APP_BASE_URL si défini (jamais de localhost en dur).
            "HTTP-Referer": _env1(env.get("APP_BASE_URL"), "https://pfe-match.ma"),
            "X-Title": "PFE-MATCH",
        },
    ),
}


def provider_order(env: Env) -> list[str]:
    """Ordre d'essai. AI_PROVIDERS (liste) sinon ordre par défaut, AI_PROVIDER en tête.

    Seuls les fournisseurs dont la clé est non vide sont retenus. AI_FALLBACK=off garde le premier seulement.
    """
    def configured(p: str) -> bool:
        return bool((env.get(PROVIDERS[p].key_env) or "").strip())

    explicit = [x.strip().lower() for x in (env.get("AI_PROVIDERS") or "").split(",")]
    explicit = [x for x in explicit if x in PROVIDERS]
    base = list(dict.fromkeys([*explicit, *DEFAULT_PROVIDER_ORDER])) if explicit else list(DEFAULT_PROVIDER_ORDER)
    wanted = (env.get("AI_PROVIDER") or "").strip().lower()
    ordered = [wanted, *[p for p in base if p != wanted]] if wanted in PROVIDERS else base
    active = [p for p in ordered if configured(p)]
    return active[:1] if (env.get("AI_FALLBACK") or "").strip().lower() == "off" else active


def extraction_enabled(env: Env) -> bool:
    return (env.get("AI_EXTRACTION") or "").strip().lower() != "off" and bool(provider_order(env))


def build_body(cfg: ProviderConfig, model: str, system: str, user: str) -> dict:
    if cfg.api == "gemini":
        return {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": user}]}],
            "generationConfig": {"temperature": 0, "responseMimeType": "application/json"},
        }
    return {
        "model": model,
        "temperature": 0,
        "response_format": {"type": "json_object"},
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
    }


def parse_text(cfg: ProviderConfig, payload: dict) -> str:
    if cfg.api == "gemini":
        parts = (((payload.get("candidates") or [{}])[0].get("content") or {}).get("parts")) or []
        return "".join(p.get("text", "") for p in parts)
    choices = payload.get("choices") or [{}]
    return ((choices[0].get("message") or {}).get("content")) or ""
