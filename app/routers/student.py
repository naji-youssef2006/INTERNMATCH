"""Espace étudiant : profil (lecture + édition sous RLS), recommandations, candidatures."""
from __future__ import annotations

import re
from datetime import date
from typing import Annotated, Any, Optional

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, ValidationError, field_validator

from app.ai import classify_certification
from app.deps import Db, require_role
from app.loader import load_candidate, load_rules_bulk
from app.scoring.engine import ScoringError, score_candidate
from app.services import scoring_config, skill_status
from app.supa import Supa, SupabaseError
from app.web import back, render

router = APIRouter(prefix="/student")
Student = Annotated[dict, Depends(require_role("student"))]

PROJECT_KINDS = ["Backend", "Front-end", "Full stack", "Data / pipeline", "Modèle ML", "Mobile", "DevOps / infra", "Autre"]
POSITION_TYPES = ["stage", "cdd", "cdi", "freelance", "projet_academique", "associatif"]
STUDY_LEVELS = ["Licence", "Master", "Cycle ingénieur", "BTS", "DUT", "Doctorat", "Autre"]


# ------------------------------ validation des formulaires (frontière) ------------------------------


class _Form(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)

    @field_validator("*", mode="before")
    @classmethod
    def _blank_to_none(cls, v: Any) -> Any:
        return None if isinstance(v, str) and not v.strip() else v


class InfoForm(_Form):
    full_name: str = Field(min_length=2, max_length=120)
    phone: Optional[str] = Field(default=None, pattern=r"^\+?[0-9 ]{6,20}$")
    city: Optional[str] = Field(default=None, max_length=80)
    study_level: Optional[str] = Field(default=None, max_length=60)
    field: Optional[str] = Field(default=None, max_length=120)
    graduation_year: Optional[int] = Field(default=None, ge=2000, le=2100)
    github_username: Optional[str] = Field(default=None, pattern=r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
    institution_free_text: Optional[str] = Field(default=None, max_length=160)


class CertForm(_Form):
    raw_name: str = Field(min_length=2, max_length=160)
    raw_issuer: Optional[str] = Field(default=None, max_length=120)
    obtained_at: Optional[date] = None
    expires_at: Optional[date] = None
    verification_url: Optional[HttpUrl] = None


class ProjectForm(_Form):
    name: str = Field(min_length=2, max_length=120)
    kind: Optional[str] = Field(default=None, max_length=40)
    description: Optional[str] = Field(default=None, max_length=2000)
    source_url: Optional[HttpUrl] = None
    role_text: Optional[str] = Field(default=None, max_length=200)
    is_team_project: bool = False
    skills_text: Optional[str] = Field(default=None, max_length=400)


class ExperienceForm(_Form):
    company_name: str = Field(min_length=2, max_length=160)
    position: Optional[str] = Field(default=None, max_length=120)
    position_type: Optional[str] = None
    sector: Optional[str] = Field(default=None, max_length=80)
    start_date: date
    end_date: Optional[date] = None

    @field_validator("position_type")
    @classmethod
    def _type(cls, v):
        if v is not None and v not in POSITION_TYPES:
            raise ValueError("type de poste inconnu")
        return v


def parse(model: type[BaseModel], form) -> tuple[Optional[BaseModel], str]:
    data = {k: form.get(k) for k in model.model_fields if k in form}
    try:
        return model.model_validate(data), ""
    except ValidationError as e:
        first = e.errors()[0]
        field = ".".join(str(x) for x in first["loc"]) or "formulaire"
        return None, f"Champ « {field} » invalide : {first['msg']}"


def _source_type(url: str) -> str:
    host = re.sub(r"^https?://", "", url).split("/")[0].lower()
    return "github" if "github.com" in host else "gitlab" if "gitlab" in host else "other"


def _clean_ilike(value: str) -> str:
    """Valeur littérale pour un filtre `ilike` : neutralise les jokers PostgREST."""
    return re.sub(r"[%*,()\\]", " ", value).strip()


# ------------------------------ profil ------------------------------


@router.get("/profile", response_class=HTMLResponse)
def profile(request: Request, user: Student, db: Db):
    t, uid = user["token"], f"eq.{user['id']}"
    try:
        prof = db.select("profiles", t, id=uid)
        sp = db.select("student_profiles", t, profile_id=uid)
        certs = db.select(
            "student_certifications", t, student_id=uid, order="created_at.desc",
            select="*,certification_catalog(name,category_id,default_tier)",
        )
        projects = db.select("student_projects", t, student_id=uid, order="created_at.desc")
        experiences = db.select("student_experiences", t, student_id=uid, order="start_date.desc.nullslast")
        tasks = db.select("task_taxonomy", t)
    except SupabaseError as e:
        return render(request, "student/profile.html", user, 503, error=str(e), prof={}, sp={}, certs=[], projects=[],
                      experiences=[], tasks=[], missions=[], kinds=PROJECT_KINDS, types=POSITION_TYPES, levels=STUDY_LEVELS)
    try:
        missions = db.select("mission_taxonomy", t)
    except SupabaseError:
        missions = []
    return render(
        request, "student/profile.html", user, error="", prof=(prof or [{}])[0], sp=(sp or [{}])[0], certs=certs,
        projects=projects, experiences=experiences, tasks=tasks, missions=missions, kinds=PROJECT_KINDS,
        types=POSITION_TYPES, levels=STUDY_LEVELS,
    )


@router.post("/profile/info")
async def save_info(request: Request, user: Student, db: Db):
    form, err = parse(InfoForm, await request.form())
    if err:
        return back("/student/profile", err=err)
    t = user["token"]
    try:
        # profiles : seules les colonnes full_name, phone, city sont modifiables (droits de colonne en base).
        db.update("profiles", t, {"full_name": form.full_name, "phone": form.phone, "city": form.city}, id=f"eq.{user['id']}")
        values = {
            "study_level": form.study_level, "field": form.field, "graduation_year": form.graduation_year,
            "github_username": form.github_username, "institution_free_text": form.institution_free_text,
        }
        try:
            db.update("student_profiles", t, values, profile_id=f"eq.{user['id']}")
        except SupabaseError:  # fiche absente (déclencheur d'inscription manqué) : création sous RLS
            db.insert("student_profiles", t, {"profile_id": user["id"], **values})
    except SupabaseError as e:
        return back("/student/profile", err=str(e))
    return back("/student/profile", msg="Informations enregistrées.")


@router.post("/profile/certifications")
async def add_certification(request: Request, user: Student, db: Db):
    form, err = parse(CertForm, await request.form())
    if err:
        return back("/student/profile", err=err)
    t = user["token"]
    row: dict[str, Any] = {
        "student_id": user["id"], "raw_name": form.raw_name, "raw_issuer": form.raw_issuer,
        "obtained_at": form.obtained_at.isoformat() if form.obtained_at else None,
        "expires_at": form.expires_at.isoformat() if form.expires_at else None,
        "verification_url": str(form.verification_url) if form.verification_url else None,
        "verification_status": "link_provided" if form.verification_url else "declared",
    }
    note = ""
    try:
        known = db.select("certification_catalog", t, select="cert_id", name=f"ilike.{_clean_ilike(form.raw_name)}", limit="1")
        if known:
            row.update(cert_id=known[0]["cert_id"], review_status="validated")
            note = "Certification reconnue dans le catalogue."
        else:
            # Inconnue : le LLM propose une catégorie (sortie validée), un humain confirme ensuite (file admin).
            out = classify_certification(form.raw_name, form.raw_issuer or "", request.app.state.cascade,
                                         request.app.state.llm_cache)
            c = out.output
            row.update(review_status="pending_review", proposed_category_id=c.category_id,
                       proposal={"category_id": c.category_id, "confidence": c.confidence, "source": out.source,
                                 "rationale": c.rationale})
            where = f"catégorie proposée : {c.category_id}" if c.category_id else "catégorie à confirmer par l'équipe"
            note = f"Certification inconnue, en attente de validation ({where}, via {'IA' if out.source != 'local' else 'règle locale'})."
        db.insert("student_certifications", t, row)
    except SupabaseError as e:
        return back("/student/profile", err=str(e))
    return back("/student/profile", msg=note)


async def _resolve_skills(db: Supa, token: str, text: str) -> tuple[list[str], list[str]]:
    ids, unknown = [], []
    for name in [x.strip() for x in text.split(",") if x.strip()][:20]:
        rows = db.select("skills", token, select="skill_id", label=f"ilike.{_clean_ilike(name)}", limit="1")
        (ids if rows else unknown).append(rows[0]["skill_id"] if rows else name)
    return list(dict.fromkeys(ids)), unknown


@router.post("/profile/projects")
async def add_project(request: Request, user: Student, db: Db):
    raw = await request.form()
    form, err = parse(ProjectForm, raw)
    if err:
        return back("/student/profile", err=err)
    t = user["token"]
    try:
        skills, unknown = await _resolve_skills(db, t, form.skills_text or "")
        url = str(form.source_url) if form.source_url else None
        db.insert("student_projects", t, {
            "student_id": user["id"], "name": form.name, "kind": form.kind, "description": form.description,
            "source_url": url, "source_type": _source_type(url) if url else None, "role_text": form.role_text,
            "is_team_project": form.is_team_project, "declared_skills": skills,
            "declared_tasks": [str(x) for x in raw.getlist("tasks")],
        })
    except SupabaseError as e:
        return back("/student/profile", err=str(e))
    note = "Projet ajouté." + (f" Outils non reconnus et ignorés : {', '.join(unknown)}." if unknown else "")
    return back("/student/profile", msg=note)


@router.post("/profile/experiences")
async def add_experience(request: Request, user: Student, db: Db):
    raw = await request.form()
    form, err = parse(ExperienceForm, raw)
    if err:
        return back("/student/profile", err=err)
    try:
        db.insert("student_experiences", user["token"], {
            "student_id": user["id"], "company_name": form.company_name, "position": form.position,
            "position_type": form.position_type, "sector": form.sector,
            "start_date": form.start_date.isoformat(), "end_date": form.end_date.isoformat() if form.end_date else None,
            "missions": [str(x) for x in raw.getlist("missions")],
        })
    except SupabaseError as e:
        return back("/student/profile", err=str(e))
    return back("/student/profile", msg="Expérience ajoutée.")


_TABLES = {"certifications": "student_certifications", "projects": "student_projects", "experiences": "student_experiences"}


@router.post("/profile/{kind}/{item_id}/delete")
def delete_item(kind: str, item_id: str, user: Student, db: Db):
    table = _TABLES.get(kind)
    if not table:
        raise HTTPException(404, "Élément inconnu")
    try:
        db.delete(table, user["token"], id=f"eq.{item_id}", student_id=f"eq.{user['id']}")
    except SupabaseError as e:
        return back("/student/profile", err=str(e))
    return back("/student/profile", msg="Élément supprimé.")


# ------------------------------ recommandations ------------------------------


@router.get("/recommendations", response_class=HTMLResponse)
def recommendations(request: Request, user: Student, db: Db):
    t = user["token"]
    items, error = [], ""
    try:
        offers = db.select("pfe_offers", t, status="eq.published", order="published_at.desc.nullslast", limit="30")
        rules = load_rules_bulk(db, t, offers)
        candidate = load_candidate(db, t, user["id"])
        applied = {a["offer_id"] for a in db.select("applications", t, select="offer_id", student_id=f"eq.{user['id']}")}
        cfg = scoring_config()
        for o in offers:
            try:
                res = score_candidate(rules[o["id"]], candidate, cfg)
            except ScoringError:
                continue  # offre aux règles incomplètes : pas de score, jamais d'exclusion du candidat
            items.append({"offer": o, "result": res, "skills": skill_status(res, rules[o["id"]]), "applied": o["id"] in applied})
        items.sort(key=lambda x: -x["result"].total)
    except SupabaseError as e:
        error = str(e)
    return render(request, "student/recommendations.html", user, items=items, error=error)


# ------------------------------ candidatures ------------------------------


@router.get("/applications", response_class=HTMLResponse)
def applications(request: Request, user: Student, db: Db):
    rows, error = [], ""
    try:
        rows = db.select("applications", user["token"], student_id=f"eq.{user['id']}", order="created_at.desc",
                         select="id,status,created_at,offer_id,pfe_offers(title,city)")
    except SupabaseError as e:
        error = str(e)
    return render(request, "student/applications.html", user, apps=rows, error=error)


@router.get("/applications/{app_id}", response_class=HTMLResponse)
def application_detail(request: Request, app_id: str, user: Student, db: Db):
    t = user["token"]
    try:
        found = db.select("applications", t, id=f"eq.{app_id}", student_id=f"eq.{user['id']}",
                          select="id,status,created_at,offer_id")
        if not found:
            raise HTTPException(404, "Candidature introuvable")
        app_row = found[0]
        offers = db.select("pfe_offers", t, id=f"eq.{app_row['offer_id']}")
        if not offers:
            raise HTTPException(404, "Offre introuvable")
        rules = load_rules_bulk(db, t, offers)[offers[0]["id"]]
        res = score_candidate(rules, load_candidate(db, t, user["id"]), scoring_config())
        try:
            decisions = db.select("human_decisions", t, application_id=f"eq.{app_id}", order="created_at.desc")
        except SupabaseError:
            decisions = []
    except (ScoringError, SupabaseError) as e:
        return render(request, "student/application.html", user, 200, error=str(e), app=None, offer=None, result=None,
                      rules=None, status={}, decisions=[])
    return render(request, "student/application.html", user, error="", app=app_row, offer=offers[0], result=res,
                  rules=rules, status=skill_status(res, rules), decisions=decisions)
