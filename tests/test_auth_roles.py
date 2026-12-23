"""Authentification, rôles, consentement et pages publiques."""


def test_health(make_client):
    r = make_client().get("/health")
    assert r.status_code == 200 and r.json() == {"status": "ok", "app": "PFE-MATCH"}


def test_root_redirects_to_offers(make_client):
    r = make_client().get("/")
    assert r.status_code == 303 and r.headers["location"] == "/offres"


def test_offers_are_public_and_only_published(make_client):
    page = make_client().get("/offres").text
    assert "PFE Data Engineer" in page and "Brouillon" not in page and "Connexion" in page


def test_offer_search_and_empty_state(make_client):
    c = make_client()
    assert "PFE Data Engineer" in c.get("/offres?q=casablanca").text
    assert "Aucune offre ne correspond" in c.get("/offres?q=zzz").text


def test_login_redirects_by_role(make_client):
    c = make_client()
    r = c.post("/login", data={"email": "etu@example.com", "password": "secret"})
    assert r.status_code == 303 and r.headers["location"] == "/student/profile"
    assert "pfe_token=tok-s" in r.headers["set-cookie"] and "HttpOnly" in r.headers["set-cookie"]
    r = c.post("/login", data={"email": "rh@example.com", "password": "secret"})
    assert r.headers["location"] == "/company/offers"


def test_login_bad_password_and_safe_next(make_client):
    c = make_client()
    assert c.post("/login", data={"email": "etu@example.com", "password": "bad"}).status_code == 401
    ok = c.post("/login", data={"email": "etu@example.com", "password": "secret", "next": "/offres/o1"})
    assert ok.headers["location"] == "/offres/o1"
    evil = c.post("/login", data={"email": "etu@example.com", "password": "secret", "next": "//evil.test"})
    assert evil.headers["location"] == "/student/profile"


def test_logout_clears_cookie(make_client):
    r = make_client("tok-s").post("/logout")
    assert r.status_code == 303 and "Max-Age=0" in r.headers["set-cookie"]


def test_protected_routes_redirect_to_login(make_client):
    c = make_client()
    for path in ("/student/profile", "/student/recommendations", "/student/applications", "/company/offers"):
        r = c.get(path)
        assert r.status_code == 303 and r.headers["location"].startswith("/login?next=")


def test_invalid_token_is_treated_as_anonymous(make_client):
    r = make_client("tok-expire").get("/student/profile")
    assert r.status_code == 303 and r.headers["location"].startswith("/login")


def test_roles_are_separated(make_client):
    assert make_client("tok-s").get("/company/offers").headers["location"] == "/student/profile"
    assert make_client("tok-c").get("/student/profile").headers["location"] == "/company/offers"


def test_consent_required_then_recorded(make_client):
    c = make_client("tok-n")
    r = c.get("/student/profile")
    assert r.status_code == 303 and r.headers["location"].startswith("/consent?next=")
    assert "Consentement" in c.get("/consent").text
    assert c.post("/consent", data={"next": "/student/profile"}).headers["location"].startswith("/consent?err=")
    ok = c.post("/consent", data={"accept": "yes", "next": "/student/profile"})
    assert ok.headers["location"] == "/student/profile"
    row = c.fake.tables["consents"][-1]
    assert row["profile_id"] == "s2" and row["purpose"] == "recruitment_matching"
    assert c.get("/student/profile").status_code == 200


def test_unknown_offer_renders_404_page(make_client):
    r = make_client().get("/offres/inconnu")
    assert r.status_code == 404 and "Retour aux offres" in r.text
