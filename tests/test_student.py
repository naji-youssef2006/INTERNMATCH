import copy

"""Espace étudiant : offres, score, what-if, recommandations, candidatures, profil (lecture et écriture sous RLS)."""


def test_offer_detail_shows_explainable_score_for_student(make_client):
    page = make_client("tok-s").get("/offres/o1").text
    assert "67 %" in page and "✓ Python" in page and "✗ Docker" in page
    assert "vérifié" in page and "hx-get=\"/offres/o1/advice\"" in page


def test_anonymous_offer_has_no_score(make_client):
    page = make_client().get("/offres/o1").text
    assert "Connectez-vous" in page and "compatibilité" not in page.lower().split("connectez-vous")[0][-200:]


def test_company_user_does_not_get_student_score(make_client):
    assert "réservé aux comptes étudiants" in make_client("tok-c").get("/offres/o1").text


def test_advice_fragment_falls_back_to_local_when_no_llm(make_client):
    out = make_client("tok-s").get("/offres/o1/advice").text
    assert "localement" in out and "Docker" in out


def test_summary_fragment_falls_back_to_local(make_client):
    out = make_client().get("/offres/o1/summary").text
    assert "pipelines de données" in out and "Résumé automatique" in out


def test_whatif_shows_delta_and_writes_nothing(make_client):
    c = make_client("tok-s")
    def snapshot():
        return copy.deepcopy({k: v for k, v in c.fake.tables.items() if v})

    before = snapshot()
    out = c.post("/offres/o1/whatif", data={"skills": "docker"}).text
    assert "+33.3" in out and "Simulation uniquement" in out
    assert snapshot() == before


def test_whatif_requires_student(make_client):
    assert make_client().post("/offres/o1/whatif", data={}).status_code == 303
    assert make_client("tok-c").post("/offres/o1/whatif", data={}).status_code == 303


def test_recommendations_rank_and_skip_offers_without_rules(make_client):
    page = make_client("tok-s").get("/student/recommendations").text
    assert "PFE Data Engineer" in page and "67 %" in page and "✓ Python" in page and "✗ Docker" in page
    assert "PFE sans règles" not in page


def test_apply_inserts_application(make_client):
    c = make_client("tok-s")
    r = c.post("/offres/o2/apply")
    assert r.status_code == 303 and r.headers["location"].startswith("/student/applications?msg=")
    assert any(a["offer_id"] == "o2" and a["student_id"] == "s1" for a in c.fake.tables["applications"])


def test_apply_reports_rls_refusal(make_client):
    r = make_client("tok-s", deny_writes={"applications"}).post("/offres/o1/apply")
    assert r.headers["location"].startswith("/offres/o1?err=") and "RLS" in r.headers["location"].replace("%20", " ")


def test_applications_list_and_detail(make_client):
    c = make_client("tok-s")
    assert "PFE Data Engineer" in c.get("/student/applications").text
    detail = c.get("/student/applications/a1").text
    assert "Explication du score" in detail and "Envoyée" in detail and 'hx-post="/offres/o1/whatif"' in detail
    assert c.get("/student/applications/inconnue").status_code == 404


def test_profile_page_lists_all_four_sections(make_client):
    page = make_client("tok-s").get("/student/profile").text
    for title in ("1. Informations", "2. Certifications", "3. Projets", "4. Expériences", "ETL Maroc", "dépôt vérifié"):
        assert title in page


def test_save_info_updates_profile_and_student_profile(make_client):
    c = make_client("tok-s")
    r = c.post("/student/profile/info", data={"full_name": "Salma E.", "city": "Rabat", "phone": "+212 600000000",
                                              "study_level": "Master", "graduation_year": "2026", "github_username": "salma"})
    assert r.headers["location"].startswith("/student/profile?msg=")
    assert c.fake.tables["profiles"][0]["full_name"] == "Salma E." and c.fake.tables["profiles"][0]["city"] == "Rabat"
    assert c.fake.tables["student_profiles"][0]["graduation_year"] == 2026


def test_save_info_validates_input_at_boundary(make_client):
    c = make_client("tok-s")
    assert c.post("/student/profile/info", data={"full_name": "S", "phone": "abc"}).headers["location"].startswith("/student/profile?err=")
    assert c.fake.tables["profiles"][0]["full_name"] == "Salma Etudiante"


def test_write_blocked_by_rls_is_reported(make_client):
    r = make_client("tok-s", deny_writes={"student_projects"}).post("/student/profile/projects", data={"name": "Mon projet"})
    assert r.headers["location"].startswith("/student/profile?err=") and "RLS" in r.headers["location"]


def test_known_certification_is_validated(make_client):
    c = make_client("tok-s")
    c.post("/student/profile/certifications", data={"raw_name": "aws cloud practitioner"})
    row = c.fake.tables["student_certifications"][0]
    assert row["cert_id"] == "aws-ccp" and row["review_status"] == "validated" and row["student_id"] == "s1"


def test_unknown_certification_goes_pending_with_proposed_category(make_client):
    c = make_client("tok-s")
    r = c.post("/student/profile/certifications", data={"raw_name": "Azure Fundamentals AZ-900", "verification_url": "https://learn.example/badge/1"})
    row = c.fake.tables["student_certifications"][0]
    assert row["review_status"] == "pending_review" and row["proposed_category_id"] == "cloud"
    assert row["verification_status"] == "link_provided" and row["proposal"]["source"] == "local"
    assert "attente" in r.headers["location"] or "attente" in r.headers["location"].replace("%C3%A9", "é")


def test_add_project_resolves_skills_and_ignores_unknown(make_client):
    c = make_client("tok-s")
    r = c.post("/student/profile/projects", data={"name": "API", "source_url": "https://github.com/s/api",
                                                  "skills_text": "python, Docker, Inconnu", "tasks": "deploy"})
    row = c.fake.tables["student_projects"][-1]
    assert row["declared_skills"] == ["python", "docker"] and row["declared_tasks"] == ["deploy"]
    assert row["source_type"] == "github"
    assert "Inconnu" in r.headers["location"]


def test_add_and_delete_experience(make_client):
    c = make_client("tok-s")
    c.post("/student/profile/experiences", data={"company_name": "OCP", "position_type": "stage", "start_date": "2025-07-01",
                                                 "end_date": "2025-09-01", "missions": "pipelines"})
    exp = c.fake.tables["student_experiences"][0]
    assert exp["missions"] == ["pipelines"] and exp["student_id"] == "s1"
    c.post(f"/student/profile/experiences/{exp['id']}/delete")
    assert c.fake.tables["student_experiences"] == []


def test_delete_unknown_kind_is_404(make_client):
    assert make_client("tok-s").post("/student/profile/secrets/x/delete").status_code == 404


