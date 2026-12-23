from __future__ import annotations

from app.matching.ranker import MatchBreakdown, rank_candidate


def simulate_added_certifications(
    required: set[str],
    candidate: set[str],
    base_cert_points: float,
    extra_cert_points: float,
    same_region: bool,
) -> dict[str, float]:
    before: MatchBreakdown = rank_candidate(required, candidate, base_cert_points, same_region)
    after: MatchBreakdown = rank_candidate(required, candidate, base_cert_points + extra_cert_points, same_region)
    return {"before": before.total, "after": after.total, "delta": round(after.total - before.total, 2)}
