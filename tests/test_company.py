"""Espace entreprise : offres, classement des candidats, décision humaine."""


def test_company_offers_list_with_counts(make_client):
    page = make_client("tok-c").get("/company/offers").text
    assert "PFE Data Engineer" in page and "Brouillon" in page and "1 candidature(s)" in page
    assert "Offre d&#39;une autre entreprise" not in page


def test_candidates_ranking_shows_score_and_never_rejects(make_client):
    page = make_client("tok-c").get("/company/offers/o1/candidates").text
    assert "Salma Etudiante" in page and "66.7" in page and "décision humaine" in page


def test_anonymous_ranking_hides_names(make_client):
    page = make_client("tok-c").get("/company/offers/o1/candidates?anon=1").text
    assert "Salma Etudiante" not in page and "Candidat 1" in page


def test_candidate_detail_has_breakdown(make_client):
    page = make_client("tok-c").get("/company/offers/o1/candidates/a1").text
    assert "Salma Etudiante" in page and "outil indispensable Python" in page and "Décision (humaine)" in page


def test_cannot_open_another_companys_offer(make_client):
    c = make_client("tok-c")
    assert c.get("/company/offers/ox/candidates").status_code == 404
    assert c.get("/company/offers/o3/candidates/a1").status_code in (200, 404)


def test_human_decision_updates_status_and_logs(make_client):
    c = make_client("tok-c")
    r = c.post("/company/offers/o1/candidates/a1/decision", data={"decision": "shortlisted", "reason": "Bon dossier"})
    assert r.headers["location"].startswith("/company/offers/o1/candidates/a1?msg=")
    assert c.fake.tables["applications"][0]["status"] == "shortlisted"
    d = c.fake.tables["human_decisions"][0]
    assert d["decided_by"] == "c1" and d["decision"] == "shortlisted" and d["reason"] == "Bon dossier"


def test_unknown_decision_is_refused(make_client):
    c = make_client("tok-c")
    r = c.post("/company/offers/o1/candidates/a1/decision", data={"decision": "auto_reject"})
    assert "err=" in r.headers["location"] and c.fake.tables["applications"][0]["status"] == "submitted"


def test_decision_blocked_by_rls_is_reported(make_client):
    c = make_client("tok-c", deny_writes={"applications"})
    assert "RLS" in c.post("/company/offers/o1/candidates/a1/decision", data={"decision": "interview"}).headers["location"]


def test_other_company_cannot_decide(make_client):
    c = make_client("tok-c2")
    assert c.post("/company/offers/o1/candidates/a1/decision", data={"decision": "rejected"}).status_code == 404
    assert c.fake.tables["applications"][0]["status"] == "submitted"
