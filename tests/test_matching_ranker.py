from app.matching.ranker import rank_candidate
from app.matching.what_if import simulate_added_certifications


def test_rank_candidate_scores_overlap_and_region():
    breakdown = rank_candidate({"python", "sql"}, {"python", "fastapi"}, cert_points=15.0, same_region=True)
    assert breakdown.total == 60.0


def test_what_if_improves_score():
    result = simulate_added_certifications({"python"}, {"python"}, 0.0, 15.0, False)
    assert result["after"] > result["before"]
