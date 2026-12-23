"""Pourcentages par catégorie : ajustement à exactement 100 %. Pur."""
from __future__ import annotations

import math

from app.scoring.types import Weights

KEYS = ("projects", "certifications", "experiences")


def weights_total(w: Weights) -> float:
    return sum(v if math.isfinite(v) else 0 for v in (w.get(k) for k in KEYS))


def normalize_weights(w: Weights, has: dict[str, bool]) -> Weights:
    """Catégories sans critère à 0, répartition proportionnelle, arrondi par plus forts restes."""
    active = [k for k in KEYS if has.get(k)]
    out = Weights()
    if not active:
        return out
    raw = [max(0.0, w.get(k) if math.isfinite(w.get(k)) else 0.0) for k in active]
    total = sum(raw)
    exact = [(r / total * 100) if total > 0 else 100 / len(active) for r in raw]
    floors = [math.floor(x) for x in exact]
    rest = 100 - sum(floors)
    order = sorted(range(len(active)), key=lambda i: (-(exact[i] - floors[i]), i))
    for i in order:
        if rest <= 0:
            break
        floors[i] += 1
        rest -= 1
    for k, v in zip(active, floors):
        setattr(out, k, v)
    return out
