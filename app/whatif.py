"""What-if : simule des ajouts hypothétiques au profil et compare les scores. Pur, sans réseau."""
from __future__ import annotations

import copy
from dataclasses import dataclass, field

from app.scoring.engine import score_candidate
from app.scoring.types import (
    Candidate, CandidateCertification, CandidateExperience, CandidateProject, OfferRules, ScoreResult,
    ScoringConfig, SkillEvidence, TaskEvidence,
)


@dataclass
class Hypothesis:
    skills: list[str] = field(default_factory=list)
    tasks: list[str] = field(default_factory=list)
    cert_category: str = ""
    cert_tier: int = 2
    extra_months: float = 0


@dataclass
class WhatIf:
    before: ScoreResult
    after: ScoreResult

    @property
    def delta(self) -> float:
        return self.after.total - self.before.total


def apply(candidate: Candidate, rules: OfferRules, h: Hypothesis) -> Candidate:
    c = copy.deepcopy(candidate)
    if h.skills or h.tasks:
        c.projects.append(CandidateProject(
            id="whatif-project", name="Projet hypothétique",
            skills=[SkillEvidence(s, "declared") for s in h.skills],
            tasks=[TaskEvidence(t, "declared") for t in h.tasks],
        ))
    if h.cert_category:
        c.certifications.append(CandidateCertification(
            id="whatif-cert", name="Certification hypothétique", cert_id=None, category_id=h.cert_category,
            default_tier=h.cert_tier, verification="declared",
        ))
    if h.extra_months > 0:
        er = rules.experiences
        c.experiences.append(CandidateExperience(
            id="whatif-exp", label="Expérience hypothétique", months=h.extra_months,
            missions=[m.id for m in er.missions],
            position_type=er.position_types[0].id if er.position_types else None,
            sector=er.sectors[0].id if er.sectors else None,
        ))
    return c


def simulate(rules: OfferRules, candidate: Candidate, h: Hypothesis, cfg: ScoringConfig) -> WhatIf:
    return WhatIf(score_candidate(rules, candidate, cfg), score_candidate(rules, apply(candidate, rules, h), cfg))
