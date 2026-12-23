from datetime import datetime, timezone

import pytest

from app.scoring.engine import (
    ScoringError, compatibility, display_score, profile_adjustment, rank_candidates, resolve_tier,
    score_candidate, validate_rules,
)
from app.scoring.types import (
    Candidate, CandidateCertification, CandidateExperience, CandidateProject, CertificationRules,
    CertRule, DurationRule, ExperienceRules, OfferRules, PointRule, ProjectRules, ReliabilityRule,
    ScoringConfig, SkillEvidence, TaskEvidence, Weights,
)
from app.scoring.weights import normalize_weights

NOW = datetime(2026, 6, 1, tzinfo=timezone.utc)


def cfg(verification: bool = False) -> ScoringConfig:
    return ScoringConfig(now=NOW, verification_enabled=verification)


def rules(**kw) -> OfferRules:
    base = dict(
        weights=Weights(50, 30, 20),
        projects=ProjectRules(
            required_tools=[PointRule("python", 4)],
            desired_tools=[PointRule("docker", 2)],
            tasks=[PointRule("deploy", 2)],
            reliability=[ReliabilityRule("public_link", 2)],
        ),
        certifications=CertificationRules(categories=["cloud"], cap_points=5, max_per_category=2),
        experiences=ExperienceRules(
            duration=DurationRule(over24=4, from12to24=3, under12=1),
            missions=[PointRule("pipelines", 2)],
        ),
    )
    base.update(kw)
    return OfferRules(**base)


def full_candidate() -> Candidate:
    return Candidate(
        projects=[
            CandidateProject(
                id="p1", name="Pipeline", public_repo=True, pushed_at="2026-05-01", commits=20,
                skills=[SkillEvidence("python", "proven"), SkillEvidence("docker", "declared")],
                tasks=[TaskEvidence("deploy", "proven")],
            )
        ],
        certifications=[
            CandidateCertification(id="c1", name="AWS SAA", cert_id="aws-saa", category_id="cloud", default_tier=1)
        ],
        experiences=[
            CandidateExperience(id="e1", label="Stage OCP", months=30, missions=["pipelines"])
        ],
    )


def test_perfect_candidate_scores_100_in_test_mode():
    res = score_candidate(rules(), full_candidate(), cfg())
    assert res.total == pytest.approx(100)
    assert res.s_projects == res.s_certifications == res.s_experiences == 1.0
    assert all(b.reason for b in res.breakdown)


def test_empty_candidate_scores_zero_and_is_not_rejected():
    res = score_candidate(rules(), Candidate(), cfg())
    assert res.total == 0
    assert any(b.reason.startswith("0 :") for b in res.breakdown)


def test_verification_mode_applies_multipliers():
    res = score_candidate(rules(), full_candidate(), cfg(verification=True))
    docker = next(b for b in res.breakdown if b.key == "docker")
    assert docker.points_obtained == pytest.approx(2 * 0.3)  # déclaré
    assert res.total < 100


def test_reason_is_readable():
    res = score_candidate(rules(), full_candidate(), cfg())
    python = next(b for b in res.breakdown if b.key == "python")
    assert python.reason == "+4 : outil indispensable python prouvé dans le projet « Pipeline »"


def test_weights_must_sum_to_100():
    with pytest.raises(ScoringError):
        validate_rules(rules(weights=Weights(50, 30, 10)))


def test_weight_without_criteria_is_rejected():
    r = rules(experiences=ExperienceRules())
    with pytest.raises(ScoringError):
        validate_rules(r)


def test_tier_resolution_order():
    cert = CandidateCertification(id="c", name="X", cert_id="k", category_id="cloud", default_tier=2)
    r = rules()
    assert resolve_tier(cert, "cloud", r)["points"] == 3
    r.certifications.cert_rules = [CertRule("k", "cloud", 1, 9)]
    assert resolve_tier(cert, "cloud", r)["points"] == 9
    pending = CandidateCertification(id="c", name="X", category_id="cloud", pending=True, default_tier=1)
    assert resolve_tier(pending, "cloud", r)["tier"] == 3


def test_max_per_category_caps_counted_certifications():
    certs = [
        CandidateCertification(id=f"c{i}", name=f"C{i}", cert_id=f"k{i}", category_id="cloud", default_tier=1)
        for i in range(3)
    ]
    res = score_candidate(rules(), Candidate(certifications=certs), cfg())
    counted = [b for b in res.breakdown if b.category == "certifications" and b.points_obtained > 0]
    assert len(counted) == 2
    assert res.s_certifications == 1.0  # 10 points obtenus, plafonné à 1


def test_expired_certification_is_discounted():
    c = CandidateCertification(
        id="c", name="Old", cert_id="k", category_id="cloud", default_tier=3, expires_at="2020-01-01"
    )
    res = score_candidate(rules(), Candidate(certifications=[c]), cfg())
    item = next(b for b in res.breakdown if b.category == "certifications")
    assert item.points_obtained == pytest.approx(0.5)
    assert "expirée" in item.reason


def test_active_repo_signal_requires_recent_push_and_commits():
    r = rules(projects=ProjectRules(reliability=[ReliabilityRule("active_repo", 3)]),
              weights=Weights(100, 0, 0))
    old = Candidate(projects=[CandidateProject(id="p", name="A", public_repo=True, pushed_at="2020-01-01", commits=50)])
    new = Candidate(projects=[CandidateProject(id="p", name="A", public_repo=True, pushed_at="2026-05-20", commits=50)])
    assert score_candidate(r, old, cfg()).total == 0
    assert score_candidate(r, new, cfg()).total == 100


def test_best_evidence_across_projects_wins():
    r = rules(weights=Weights(100, 0, 0),
              projects=ProjectRules(required_tools=[PointRule("python", 10)]))
    c = Candidate(projects=[
        CandidateProject(id="a", name="A", skills=[SkillEvidence("python", "declared")]),
        CandidateProject(id="b", name="B", skills=[SkillEvidence("python", "proven")]),
    ])
    res = score_candidate(r, c, cfg(verification=True))
    assert res.total == 100
    assert "« B »" in res.breakdown[0].reason


def test_related_tools_bonus_is_capped_by_ratio():
    r = rules(weights=Weights(100, 0, 0),
              projects=ProjectRules(required_tools=[PointRule("python", 2)], related_tools=["rust", "go"]))
    c = Candidate(projects=[CandidateProject(
        id="p", name="P", skills=[SkillEvidence("python", "proven"), SkillEvidence("rust", "proven"),
                                  SkillEvidence("go", "proven")])])
    res = score_candidate(r, c, cfg())
    assert res.total == 100
    assert any(b.criterion == "related_tool" for b in res.breakdown)


def test_experience_duration_brackets():
    r = rules(weights=Weights(0, 0, 100), projects=ProjectRules(), certifications=CertificationRules())
    def months(n):
        return Candidate(experiences=[CandidateExperience(id="e", label="E", months=n, missions=["pipelines"])])
    low = score_candidate(r, months(6), cfg())
    mid = score_candidate(r, months(18), cfg())
    high = score_candidate(r, months(30), cfg())
    assert low.total < mid.total < high.total


def test_score_is_deterministic():
    a = score_candidate(rules(), full_candidate(), cfg())
    b = score_candidate(rules(), full_candidate(), cfg())
    assert a == b


def test_balanced_mode_penalises_irregular_profiles():
    c = Candidate(projects=full_candidate().projects)
    std = score_candidate(rules(), c, cfg())
    bal = score_candidate(rules(profile_mode="balanced"), c, cfg())
    assert bal.total < std.total
    assert bal.profile_adjustment < 0


def test_specialist_bonus_needs_proven_dominant_criterion():
    w = Weights(70, 20, 10)
    assert profile_adjustment("specialist", w, {"projects": 1, "certifications": 0, "experiences": 0},
                              {"projects": 0.5, "certifications": 0, "experiences": 0}) == 0
    bonus = profile_adjustment("specialist", w, {"projects": 1, "certifications": 0, "experiences": 0},
                               {"projects": 1.0, "certifications": 0, "experiences": 0})
    assert bonus == 8


def test_trust_score_reflects_verified_share():
    res = score_candidate(rules(), full_candidate(), cfg(verification=True))
    assert 0 < res.trust_score < 100


def test_ranking_tiebreaks():
    a = score_candidate(rules(), full_candidate(), cfg())
    b = score_candidate(rules(), full_candidate(), cfg())
    c = score_candidate(rules(), Candidate(), cfg())
    ranked = rank_candidates([
        {"id": "late", "result": b, "applied_at": "2026-05-02"},
        {"id": "none", "result": c, "applied_at": "2026-05-01"},
        {"id": "early", "result": a, "applied_at": "2026-05-01"},
    ])
    assert [x["id"] for x in ranked] == ["early", "late", "none"]
    assert ranked[1]["tie_break"] == "applied_at"
    assert ranked[2]["tie_break"] == "total"


def test_display_helpers():
    assert display_score(72.449) == "72.4"
    assert compatibility(72.5) == 73


def test_normalize_weights_sums_to_100():
    w = normalize_weights(Weights(1, 1, 1), {"projects": True, "certifications": True, "experiences": True})
    assert w.projects + w.certifications + w.experiences == 100
    only = normalize_weights(Weights(10, 50, 40), {"projects": True, "certifications": False, "experiences": False})
    assert (only.projects, only.certifications, only.experiences) == (100, 0, 0)

