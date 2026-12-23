from app.cv.parser import parse_cv_text


def test_parse_cv_extracts_known_skills():
    parsed = parse_cv_text("Backend dev with Python and FastAPI", ["Python", "FastAPI", "Rust"], ["AWS"])
    assert parsed.skills == ["Python", "FastAPI"]
    assert parsed.certifications == []
