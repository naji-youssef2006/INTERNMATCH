from __future__ import annotations

from app.matching.ranker import rank_candidate


def score_offer_request(
    required_skills: list[str],
    candidate_skills: list[str],
    cert_points: float = 0.0,
    same_region: bool = False,
) -> dict[str, float]:
    breakdown = rank_candidate(
        set(required_skills),
        set(candidate_skills),
        cert_points=cert_points,
        same_region=same_region,
    )
    return {
        "skill_score": breakdown.skill_score,
        "cert_score": breakdown.cert_score,
        "location_bonus": breakdown.location_bonus,
        "total": breakdown.total,
    }
