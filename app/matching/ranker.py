from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class MatchBreakdown:
    skill_score: float
    cert_score: float
    location_bonus: float

    @property
    def total(self) -> float:
        return round(min(100.0, self.skill_score + self.cert_score + self.location_bonus), 2)


def rank_candidate(required: set[str], candidate: set[str], cert_points: float, same_region: bool) -> MatchBreakdown:
    ratio = (len(required & candidate) / len(required)) if required else 0.0
    skill_score = ratio * 70.0
    cert_score = min(20.0, cert_points)
    location_bonus = 10.0 if same_region else 0.0
    return MatchBreakdown(skill_score=skill_score, cert_score=cert_score, location_bonus=location_bonus)
