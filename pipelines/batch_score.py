from __future__ import annotations

from app.matching.ranker import rank_candidate


def score_batch(pairs: list[tuple[set[str], set[str], float, bool]]) -> list[float]:
    return [
        rank_candidate(req, cand, certs, region).total
        for req, cand, certs, region in pairs
    ]
