from app.api.routes_health import health_payload
from app.api.routes_matching import score_offer_request


def test_health_payload():
    assert health_payload()["status"] == "ok"


def test_score_offer_request():
    res = score_offer_request(["python", "sql"], ["python"], cert_points=10.0, same_region=True)
    assert res["total"] == 55.0
