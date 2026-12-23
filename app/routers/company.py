"""Espace entreprise : offres, classement des candidats, décision humaine (aucun rejet automatique)."""
from __future__ import annotations

from typing import Annotated, Optional

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import HTMLResponse

from app.deps import Db, require_role
from app.loader import load_candidate, load_rules_bulk
from app.scoring.engine import ScoringError, rank_candidates, score_candidate
from app.services import HUMAN_DECISIONS, company_ids, scoring_config, skill_status
from app.supa import Supa, SupabaseError
from app.web import back, render

router = APIRouter(prefix="/company")
Company = Annotated[dict, Depends(require_role("company"))]


def _own_offer(db: Supa, user: dict, offer_id: str) -> dict:
    """Offre appartenant à une entreprise de l'utilisateur (sinon 404, sans révéler son existence)."""
    ids = company_ids(db, user["token"], user["id"])
    rows = db.select("pfe_offers", user["token"], id=f"eq.{offer_id}", company_id=f"in.({','.join(ids)})") if ids else []
    if not rows:
        raise HTTPException(404, "Offre introuvable")
    return rows[0]


@router.get("/offers", response_class=HTMLResponse)
def my_offers(request: Request, user: Company, db: Db):
    t = user["token"]
    offers, counts, error = [], {}, ""
    try:
        ids = company_ids(db, t, user["id"])
        if ids:
            offers = db.select("pfe_offers", t, company_id=f"in.({','.join(ids)})", order="created_at.desc")
        if offers:
            for a in db.select("applications", t, select="offer_id", offer_id=f"in.({','.join(o['id'] for o in offers)})"):
                counts[a["offer_id"]] = counts.get(a["offer_id"], 0) + 1
    except SupabaseError as e:
        error = str(e)
    return render(request, "company/offers.html", user, offers=offers, counts=counts, error=error)


def _score_applications(db: Supa, user: dict, offer: dict, apps: list[dict]):
    t = user["token"]
    rules = load_rules_bulk(db, t, [offer])[offer["id"]]
    cfg = scoring_config()
    items = []
    for a in apps:
        res = score_candidate(rules, load_candidate(db, t, a["student_id"]), cfg)
        items.append({"app": a, "result": res, "applied_at": a["created_at"]})
    return rules, items


@router.get("/offers/{offer_id}/candidates", response_class=HTMLResponse)
def candidates(request: Request, offer_id: str, user: Company, db: Db, anon: int = 0):
    offer = _own_offer(db, user, offer_id)
    t, error, ranked, names = user["token"], "", [], {}
    try:
        apps = db.select("applications", t, offer_id=f"eq.{offer_id}", order="created_at.asc", limit="100")
        if apps:
            names = {p["id"]: p["full_name"] for p in db.select(
                "profiles", t, select="id,full_name", id=f"in.({','.join(a['student_id'] for a in apps)})")}
        _rules, items = _score_applications(db, user, offer, apps)
        ranked = rank_candidates(items)
    except (ScoringError, SupabaseError) as e:
        error = str(e)
    return render(request, "company/candidates.html", user, offer=offer, ranked=ranked, names=names, anon=bool(anon), error=error)


@router.get("/offers/{offer_id}/candidates/{app_id}", response_class=HTMLResponse)
def candidate_detail(request: Request, offer_id: str, app_id: str, user: Company, db: Db, anon: int = 0):
    offer = _own_offer(db, user, offer_id)
    t = user["token"]
    try:
        found = db.select("applications", t, id=f"eq.{app_id}", offer_id=f"eq.{offer_id}")
        if not found:
            raise HTTPException(404, "Candidature introuvable")
        a = found[0]
        profiles = db.select("profiles", t, select="id,full_name", id=f"eq.{a['student_id']}")
        rules, items = _score_applications(db, user, offer, [a])
        try:
            decisions = db.select("human_decisions", t, application_id=f"eq.{app_id}", order="created_at.desc")
        except SupabaseError:
            decisions = []
    except (ScoringError, SupabaseError) as e:
        return render(request, "company/candidate.html", user, 200, error=str(e), offer=offer, app=None, result=None,
                      rules=None, name="", status={}, decisions=[], anon=bool(anon), decisions_list=HUMAN_DECISIONS)
    name = "Candidat anonymisé" if anon else (profiles[0]["full_name"] if profiles else "Candidat")
    return render(request, "company/candidate.html", user, error="", offer=offer, app=a, result=items[0]["result"], rules=rules,
                  name=name, status=skill_status(items[0]["result"], rules), decisions=decisions, anon=bool(anon),
                  decisions_list=HUMAN_DECISIONS)


@router.post("/offers/{offer_id}/candidates/{app_id}/decision")
def decide(offer_id: str, app_id: str, user: Company, db: Db, decision: Annotated[str, Form()],
           reason: Annotated[str, Form()] = ""):
    """Décision humaine : statut de la candidature + trace dans `human_decisions`. Rien n'est automatique."""
    path = f"/company/offers/{offer_id}/candidates/{app_id}"
    if decision not in HUMAN_DECISIONS:
        return back(path, err="Décision inconnue.")
    _own_offer(db, user, offer_id)
    t = user["token"]
    try:
        db.update("applications", t, {"status": decision}, id=f"eq.{app_id}", offer_id=f"eq.{offer_id}")
        db.insert("human_decisions", t, {
            "application_id": app_id, "decided_by": user["id"], "decision": decision, "reason": reason.strip()[:500] or None,
        })
    except SupabaseError as e:
        return back(path, err=str(e))
    return back(path, msg="Décision enregistrée.")
