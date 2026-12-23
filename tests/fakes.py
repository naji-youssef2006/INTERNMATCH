"""Faux Supabase en mémoire (GoTrue + PostgREST) pour les tests : filtres eq/in/ilike, écritures, refus RLS simulé."""
import copy
import json
import re
import uuid

import httpx

USERS = {  # email -> (mot de passe, id, jeton)
    "etu@example.com": ("secret", "s1", "tok-s"),
    "nouveau@example.com": ("secret", "s2", "tok-n"),
    "rh@example.com": ("secret", "c1", "tok-c"),
    "autre@example.com": ("secret", "c2", "tok-c2"),
}
TOKENS = {tok: (uid, email) for email, (_, uid, tok) in USERS.items()}

OFFER_1 = {"id": "o1", "company_id": "co1", "title": "PFE Data Engineer", "city": "Casablanca", "duration_months": 6,
           "description": "Construire des pipelines de données avec Python.", "status": "published",
           "published_at": "2026-05-01", "created_at": "2026-05-01"}
OFFER_2 = {"id": "o2", "company_id": "co1", "title": "PFE sans règles", "city": "Rabat", "status": "published",
           "published_at": "2026-04-01", "created_at": "2026-04-01"}
OFFER_3 = {"id": "o3", "company_id": "co1", "title": "Brouillon", "status": "draft", "created_at": "2026-03-01"}
OFFER_X = {"id": "ox", "company_id": "co9", "title": "Offre d'une autre entreprise", "status": "published",
           "published_at": "2026-02-01", "created_at": "2026-02-01"}


def fresh_tables() -> dict[str, list[dict]]:
    return copy.deepcopy({
        "profiles": [
            {"id": "s1", "role": "student", "full_name": "Salma Etudiante", "email": "etu@example.com"},
            {"id": "s2", "role": "student", "full_name": "Nouveau", "email": "nouveau@example.com"},
            {"id": "c1", "role": "company", "full_name": "Rachid RH", "email": "rh@example.com"},
            {"id": "c2", "role": "company", "full_name": "Autre RH", "email": "autre@example.com"},
        ],
        "consents": [
            {"id": "k1", "profile_id": "s1", "purpose": "recruitment_matching", "policy_version": "2026-01"},
            {"id": "k3", "profile_id": "c1", "purpose": "recruitment_matching", "policy_version": "2026-01"},
            {"id": "k4", "profile_id": "c2", "purpose": "recruitment_matching", "policy_version": "2026-01"},
        ],
        "company_members": [{"company_id": "co1", "profile_id": "c1"}, {"company_id": "co9", "profile_id": "c2"}],
        "pfe_offers": [OFFER_1, OFFER_2, OFFER_3, OFFER_X],
        "offer_weights": [{"offer_id": "o1", "w_projects": 100, "w_certifications": 0, "w_experiences": 0}],
        "offer_project_rules": [
            {"offer_id": "o1", "criterion": "required_tool", "skill_id": "python", "value": None, "points": 4},
            {"offer_id": "o1", "criterion": "desired_tool", "skill_id": "docker", "value": None, "points": 2},
        ],
        "skills": [{"skill_id": "python", "label": "Python"}, {"skill_id": "docker", "label": "Docker"}],
        "task_taxonomy": [{"task_id": "deploy", "label_fr": "Déployer dans le cloud"}],
        "mission_taxonomy": [{"mission_id": "pipelines", "label_fr": "Construire des pipelines"}],
        "certification_catalog": [{"cert_id": "aws-ccp", "name": "AWS Cloud Practitioner"}],
        "student_profiles": [{"profile_id": "s1", "study_level": "Master", "field": "data"}],
        "student_projects": [{"id": "p1", "student_id": "s1", "name": "ETL Maroc", "kind": "Data / pipeline",
                              "declared_skills": ["python"], "declared_tasks": [], "repo_status": "ok",
                              "source_url": "https://github.com/x/etl", "project_evidence": [], "created_at": "2026-01-01"}],
        "student_certifications": [], "student_experiences": [],
        "applications": [{"id": "a1", "offer_id": "o1", "student_id": "s1", "status": "submitted",
                          "created_at": "2026-05-02", "pfe_offers": {"title": "PFE Data Engineer", "city": "Casablanca"}}],
        "human_decisions": [],
    })


class FakeSupabase:
    def __init__(self, deny_writes: set[str] | None = None):
        self.tables = fresh_tables()
        self.deny_writes = deny_writes or set()
        self.transport = httpx.MockTransport(self.handle)

    # --- filtrage PostgREST --------------------------------------------------
    @staticmethod
    def _match(row: dict, params: dict[str, str]) -> bool:
        for key, val in params.items():
            if key in ("select", "order", "limit"):
                continue
            cell = row.get(key)
            if val.startswith("eq."):
                if str(cell) != val[3:]:
                    return False
            elif val.startswith("in.("):
                if str(cell) not in val[4:-1].split(","):
                    return False
            elif val.startswith("ilike."):
                if str(cell or "").lower() != val[6:].lower():
                    return False
        return True

    def handle(self, request: httpx.Request) -> httpx.Response:
        path, params = request.url.path, dict(request.url.params)
        auth = request.headers.get("authorization", "")
        if path == "/auth/v1/token":
            body = json.loads(request.content)
            u = USERS.get(body.get("email"))
            if u and u[0] == body.get("password"):
                return httpx.Response(200, json={"access_token": u[2]})
            return httpx.Response(400, json={"error": "invalid_grant"})
        if path == "/auth/v1/user":
            tok = auth.removeprefix("Bearer ")
            if tok in TOKENS:
                return httpx.Response(200, json={"id": TOKENS[tok][0], "email": TOKENS[tok][1]})
            return httpx.Response(401)
        table = path.rsplit("/", 1)[-1]
        rows = self.tables.setdefault(table, [])
        if request.method == "GET":
            found = [r for r in rows if self._match(r, params)]
            if "limit" in params:
                found = found[: int(params["limit"])]
            return httpx.Response(200, json=found)
        if table in self.deny_writes:
            return httpx.Response(403, json={"code": "42501"})
        if request.method == "POST":
            row = {"id": str(uuid.uuid4()), **json.loads(request.content)}
            rows.append(row)
            return httpx.Response(201, json=[row])
        targets = [r for r in rows if self._match(r, params)]
        if request.method == "PATCH":
            for r in targets:
                r.update(json.loads(request.content))
            return httpx.Response(200, json=targets)
        if request.method == "DELETE":
            for r in targets:
                rows.remove(r)
            return httpx.Response(200, json=targets)
        return httpx.Response(405)
