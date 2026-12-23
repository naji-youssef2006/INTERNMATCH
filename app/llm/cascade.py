"""Cascade multi-fournisseurs avec disjoncteur (pauses après quota, clé refusée ou panne).

`complete_json` ne lève jamais : en cas d'échec il renvoie `text=None` et un motif lisible,
pour que l'appelant bascule sur son repli local.
"""
from __future__ import annotations

import os
import time
from dataclasses import dataclass, field
from typing import Callable, Mapping, Optional

import httpx

from app.llm.providers import (
    COOLDOWN, LLM_TIMEOUT_S, PROVIDERS, ProviderConfig, build_body, parse_text, provider_order,
)


@dataclass
class Attempt:
    provider: str
    model: str
    ok: bool
    reason: str


@dataclass
class CascadeResult:
    text: Optional[str]
    provider: Optional[str] = None
    model: Optional[str] = None
    reason: Optional[str] = None
    attempts: list[Attempt] = field(default_factory=list)


class _ProviderError(Exception):
    """Erreur d'un fournisseur. `skip_provider` : inutile d'essayer son modèle de secours."""

    def __init__(self, message: str, cooldown_ms: int, skip_provider: bool = True):
        super().__init__(message)
        self.cooldown_ms = cooldown_ms
        self.skip_provider = skip_provider


def _int_env(env: Mapping[str, str], name: str, default: int) -> int:
    try:
        return int((env.get(name) or "").strip()) or default
    except ValueError:
        return default


class LlmCascade:
    def __init__(
        self,
        env: Optional[Mapping[str, str]] = None,
        transport: Optional[httpx.BaseTransport] = None,
        clock: Callable[[], float] = time.monotonic,
        timeout: float = LLM_TIMEOUT_S,
    ):
        self.env: Mapping[str, str] = env if env is not None else dict(os.environ)
        self._transport = transport
        self._clock = clock
        self._timeout = timeout
        self._cooldown_until: dict[str, float] = {}

    # --- état du disjoncteur -------------------------------------------------
    def _cooling(self, provider: str) -> bool:
        return self._cooldown_until.get(provider, 0.0) > self._clock()

    def _trip(self, provider: str, ms: int) -> None:
        self._cooldown_until[provider] = self._clock() + ms / 1000

    def active_providers(self) -> list[str]:
        return provider_order(self.env)

    # --- appel HTTP ----------------------------------------------------------
    def _call(self, cfg: ProviderConfig, model: str, system: str, user: str) -> str:
        key = (self.env.get(cfg.key_env) or "").strip()
        try:
            with httpx.Client(transport=self._transport, timeout=self._timeout) as client:
                res = client.post(
                    cfg.url(model), headers=cfg.headers(key, self.env), json=build_body(cfg, model, system, user)
                )
        except httpx.TimeoutException:
            raise _ProviderError("délai dépassé", COOLDOWN["failure_ms"])
        except httpx.HTTPError:
            raise _ProviderError("fournisseur injoignable", COOLDOWN["failure_ms"])

        status = res.status_code
        if status == 429:
            retry_ms = None
            try:
                retry_ms = int(float(res.headers.get("retry-after", "")) * 1000)
            except ValueError:
                pass
            if retry_ms is not None and 0 < retry_ms <= COOLDOWN["max_retry_after_ms"]:
                raise _ProviderError("limite de débit atteinte", retry_ms)
            if retry_ms is not None:
                raise _ProviderError("quota journalier épuisé", _int_env(self.env, "AI_QUOTA_COOLDOWN_MS", COOLDOWN["daily_quota_ms"]))
            raise _ProviderError("limite de débit atteinte", _int_env(self.env, "AI_COOLDOWN_MS", COOLDOWN["rate_limit_ms"]))
        if status in (401, 403):
            raise _ProviderError("clé API refusée", COOLDOWN["auth_ms"])
        if status == 404:
            raise _ProviderError("modèle introuvable", COOLDOWN["model_missing_ms"], skip_provider=False)
        if status >= 400:
            raise _ProviderError(f"erreur HTTP {status}", COOLDOWN["failure_ms"])
        try:
            text = parse_text(cfg, res.json())
        except (ValueError, AttributeError, TypeError, IndexError):
            raise _ProviderError("réponse illisible", COOLDOWN["failure_ms"])
        if not text.strip():
            raise _ProviderError("réponse vide", COOLDOWN["failure_ms"])
        return text

    # --- API publique --------------------------------------------------------
    def complete_json(self, system: str, user: str) -> CascadeResult:
        order = self.active_providers()
        if not order:
            return CascadeResult(None, reason="aucun fournisseur LLM configuré")
        attempts: list[Attempt] = []
        for pid in order:
            cfg = PROVIDERS[pid]
            if self._cooling(pid):
                attempts.append(Attempt(pid, "-", False, "en pause (disjoncteur)"))
                continue
            for model in cfg.models(self.env):
                try:
                    text = self._call(cfg, model, system, user)
                except _ProviderError as e:
                    attempts.append(Attempt(pid, model, False, str(e)))
                    self._trip(pid, e.cooldown_ms)
                    if e.skip_provider:
                        break
                    continue
                attempts.append(Attempt(pid, model, True, "ok"))
                return CascadeResult(text, provider=pid, model=model, attempts=attempts)
        detail = "; ".join(f"{a.provider}: {a.reason}" for a in attempts)
        return CascadeResult(None, reason=f"tous les fournisseurs LLM ont échoué ({detail})", attempts=attempts)
