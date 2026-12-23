"""Exécution encadrée d'une fonction LLM : cache, schéma strict, une nouvelle tentative, repli local.

Le LLM ne note jamais : il extrait ou propose. Un échec se termine toujours par `fallback()`
avec un motif lisible (`reason`). Aucune donnée personnelle ne doit figurer dans `input_data`.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from typing import Any, Callable, Generic, Optional, Protocol, TypeVar

from pydantic import BaseModel, ValidationError

from app.llm.cascade import LlmCascade

T = TypeVar("T", bound=BaseModel)


class LlmCache(Protocol):
    def get(self, key: str) -> Optional[Any]: ...
    def set(self, key: str, function_name: str, output: Any) -> None: ...


class MemoryCache:
    def __init__(self) -> None:
        self._data: dict[str, Any] = {}

    def get(self, key: str) -> Optional[Any]:
        return self._data.get(key)

    def set(self, key: str, function_name: str, output: Any) -> None:
        self._data[key] = output

    def __len__(self) -> int:
        return len(self._data)


def cache_key(function_name: str, input_data: Any) -> str:
    raw = json.dumps(input_data, sort_keys=True, ensure_ascii=False, default=str)
    return f"{function_name}:{hashlib.sha256(raw.encode('utf-8')).hexdigest()}"


def extract_json(text: str) -> Any:
    """Extrait l'objet JSON d'une réponse (tolère les blocs ```json)."""
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
    raw = (m.group(1) if m else text).strip()
    start, end = raw.find("{"), raw.rfind("}")
    if start < 0 or end < start:
        raise ValueError("pas d'objet JSON")
    return json.loads(raw[start : end + 1])


@dataclass
class LlmRunResult(Generic[T]):
    output: Any
    source: str  # "cache" | "llm" | "local"
    calls: int = 0
    provider: Optional[str] = None
    reason: Optional[str] = None  # motif lisible quand source == "local"


def run_llm_function(
    *,
    function_name: str,
    input_data: Any,
    system: str,
    user: str,
    schema: type[T],
    cascade: Optional[LlmCascade],
    cache: LlmCache,
    fallback: Callable[[], Any],
) -> LlmRunResult:
    key = cache_key(function_name, input_data)
    try:
        cached = cache.get(key)
        if cached is not None:
            return LlmRunResult(schema.model_validate(cached), "cache")
    except (ValidationError, Exception):  # cache illisible ou périmé : on continue
        pass

    if cascade is None:
        return LlmRunResult(fallback(), "local", reason="aucun fournisseur LLM configuré")

    calls = 0
    reason = "réponse invalide"
    for _ in range(2):  # une seule nouvelle tentative
        calls += 1
        res = cascade.complete_json(system, user)
        if res.text is None:
            reason = res.reason or "échec du LLM"
            break  # la cascade a déjà essayé tous les fournisseurs
        try:
            parsed = schema.model_validate(extract_json(res.text))
        except (ValueError, ValidationError):
            reason = "sortie non conforme au schéma"
            continue
        try:
            cache.set(key, function_name, parsed.model_dump())
        except Exception:  # un cache en panne ne doit jamais casser la fonction
            pass
        return LlmRunResult(parsed, "llm", calls=calls, provider=res.provider)
    return LlmRunResult(fallback(), "local", calls=calls, reason=reason)
