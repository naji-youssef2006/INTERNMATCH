from app.analytics.funnel import compute_funnel
from app.analytics.skill_gaps import top_missing_skills
from app.matching.embeddings import cosine_similarity
from pipelines.reconcile_offers import reconcile_sources


def test_funnel_and_gaps():
    funnel = compute_funnel([{"type": "view"}, {"type": "view"}, {"type": "apply"}])
    assert funnel.conversion_rate == 50.0
    gaps = top_missing_skills({"python"}, [{"python", "sql"}, {"sql", "docker"}])
    assert gaps[0] == ("sql", 2)


def test_embeddings_and_reconcile():
    assert cosine_similarity([1.0, 0.0], [1.0, 0.0]) == 1.0
    merged = reconcile_sources([{"id": "1", "title": "New"}], [{"id": "1", "title": "Old"}])
    assert merged[0]["title"] == "New"
