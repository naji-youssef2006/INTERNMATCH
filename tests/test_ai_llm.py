"""Cascade multi-LLM, sorties structurées (Pydantic) et repli local. Aucun appel réseau réel."""
import json

import httpx

from app.ai import classify_certification, local_classification, summarize_offer
from app.llm.cascade import LlmCascade
from app.llm.providers import provider_order
from app.llm.run import MemoryCache

KEYS = {"GEMINI_API_KEY": "fake-g", "GROQ_API_KEY": "fake-q", "MISTRAL_API_KEY": "fake-m", "OPENROUTER_API_KEY": "fake-o"}


def openai_reply(content: str) -> httpx.Response:
    return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})


def gemini_reply(content: str) -> httpx.Response:
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": content}]}}]})


def cascade(handler, env=None) -> LlmCascade:
    return LlmCascade(env or KEYS, transport=httpx.MockTransport(handler))


def test_provider_order_default_and_overrides():
    assert provider_order(KEYS) == ["gemini", "groq", "mistral", "openrouter"]
    assert provider_order({**KEYS, "AI_PROVIDER": "mistral"})[0] == "mistral"
    assert provider_order({**KEYS, "AI_PROVIDERS": "groq,gemini"})[:2] == ["groq", "gemini"]
    assert provider_order({"GROQ_API_KEY": "x"}) == ["groq"]  # seules les clés présentes comptent
    assert provider_order({**KEYS, "AI_FALLBACK": "off"}) == ["gemini"]
    assert provider_order({}) == []


def test_first_provider_answers_and_key_is_in_header_not_url():
    seen = []

    def handler(req: httpx.Request):
        seen.append(req)
        return gemini_reply('{"ok": true}')

    res = cascade(handler).complete_json("sys", "user")
    assert res.text == '{"ok": true}' and res.provider == "gemini"
    assert seen[0].headers["x-goog-api-key"] == "fake-g" and "fake-g" not in str(seen[0].url)


def test_falls_through_providers_on_quota_and_auth_errors():
    def handler(req: httpx.Request):
        host = req.url.host
        if "googleapis" in host:
            return httpx.Response(429, headers={"retry-after": "30"})
        if "groq" in host:
            return httpx.Response(401)
        return openai_reply('{"ok": 1}')

    res = cascade(handler).complete_json("s", "u")
    assert res.provider == "mistral"
    assert [a.reason for a in res.attempts[:2]] == ["limite de débit atteinte", "clé API refusée"]


def test_missing_model_tries_the_fallback_model_of_the_same_provider():
    calls = []

    def handler(req: httpx.Request):
        calls.append(str(req.url))
        return httpx.Response(404) if len(calls) == 1 else gemini_reply("{}")

    res = cascade(handler, {"GEMINI_API_KEY": "k"}).complete_json("s", "u")
    assert res.provider == "gemini" and len(calls) == 2 and calls[0] != calls[1]


def test_circuit_breaker_skips_a_failing_provider_on_next_call():
    hits = {"gemini": 0}
    now = [0.0]

    def handler(req: httpx.Request):
        if "googleapis" in req.url.host:
            hits["gemini"] += 1
            return httpx.Response(500)
        return openai_reply("{}")

    c = LlmCascade(KEYS, transport=httpx.MockTransport(handler), clock=lambda: now[0])
    c.complete_json("s", "u")
    c.complete_json("s", "u")
    assert hits["gemini"] == 1  # en pause à la 2e requête
    now[0] = 60.0
    c.complete_json("s", "u")
    assert hits["gemini"] == 2  # pause terminée


def test_all_providers_down_returns_readable_reason_never_raises():
    res = cascade(lambda r: httpx.Response(503)).complete_json("s", "u")
    assert res.text is None and "tous les fournisseurs LLM ont échoué" in res.reason
    timeout = cascade(lambda r: (_ for _ in ()).throw(httpx.ConnectTimeout("t"))).complete_json("s", "u")
    assert timeout.text is None and "délai dépassé" in timeout.reason


def test_no_key_configured_means_local_fallback_with_reason():
    out = classify_certification("Azure AZ-900", "Microsoft", LlmCascade({}), MemoryCache())
    assert out.source == "local" and "aucun fournisseur" in out.reason and out.output.category_id == "cloud"


def test_classification_uses_valid_llm_output_and_caches_it():
    n = []

    def handler(req):
        n.append(1)
        return gemini_reply('```json\n{"category_id": "cybersecurity", "confidence": 0.9, "rationale": "sécurité"}\n```')

    cache = MemoryCache()
    c = cascade(handler)
    first = classify_certification("Offensive Security OSCP", "OffSec", c, cache)
    again = classify_certification("Offensive Security OSCP", "OffSec", c, cache)
    assert first.source == "llm" and first.output.category_id == "cybersecurity"
    assert again.source == "cache" and len(n) == 1


def test_invalid_llm_output_is_rejected_then_local_fallback():
    calls = []

    def handler(req):
        calls.append(1)
        return gemini_reply(json.dumps({"category_id": "astrologie", "confidence": 5}))  # hors schéma

    out = classify_certification("Certificat de cloud AWS", "", cascade(handler), MemoryCache())
    assert out.source == "local" and out.reason == "sortie non conforme au schéma"
    assert out.output.category_id == "cloud" and len(calls) == 2  # une seule nouvelle tentative


def test_garbage_non_json_is_handled():
    out = summarize_offer("PFE Data", "Pipelines Python et SQL.", cascade(lambda r: gemini_reply("pas du json")), MemoryCache())
    assert out.source == "local" and "Pipelines" in out.output.summary


def test_unknown_certification_left_to_human_when_nothing_matches():
    c = local_classification("Certificat Zorglub", "")
    assert c.category_id is None


def test_summary_from_llm_is_validated():
    reply = '{"summary": "Stage data en pipelines.", "keywords": ["data", "python"]}'
    out = summarize_offer("PFE", "Long texte d'offre", cascade(lambda r: openai_reply(reply), {"GROQ_API_KEY": "k"}), MemoryCache())
    assert out.source == "llm" and out.output.keywords == ["data", "python"] and out.provider == "groq"
