"""Routes publiques et communes : connexion, consentement, offres, score, conseils, what-if, candidature."""
from __future__ import annotations

from typing import Annotated, Optional

from fastapi import APIRouter, Form, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from app.ai import summarize_offer
from app.coach import advise
from app.config import get_settings
from app.deps import COOKIE, Db, User, require_role
from app.scoring.engine import ScoringError, score_candidate
from app.services import (
    CONSENT_POLICY_VERSION, CONSENT_PURPOSE, HOME, load_offer, safe_next, score_for_student, skill_status,
)
from app.supa import SupabaseError
from app.web import back, render
from app.whatif import Hypothesis, simulate
from fastapi import Depends

router = APIRouter()


@router.get("/", include_in_schema=False)
def home() -> RedirectResponse:
    return RedirectResponse("/offres", status_code=303)


# ------------------------------ authentification ------------------------------


@router.get("/login", response_class=HTMLResponse)
def login_page(request: Request, user: User, next: str = ""):
    if user:
        return RedirectResponse(HOME.get(user["role"], "/offres"), status_code=303)
    return render(request, "login.html", None, next=safe_next(next, ""))


@router.post("/login")
def login(request: Request, db: Db, email: Annotated[str, Form()], password: Annotated[str, Form()],
          next: Annotated[str, Form()] = ""):
    try:
        token = db.sign_in(email.strip(), password)
        if not token:
            return render(request, "login.html", None, 401, error="Email ou mot de passe incorrect.", next=safe_next(next, ""))
        user = db.get_user(token)
        role = "student"
        if user:
            rows = db.select("profiles", token, select="role", id=f"eq.{user['id']}")
            role = rows[0]["role"] if rows else "student"
    except SupabaseError as e:
        return render(request, "login.html", None, 503, error=str(e), next="")
    res = RedirectResponse(safe_next(next, HOME.get(role, "/offres")), status_code=303)
    res.set_cookie(COOKIE, token, httponly=True, samesite="lax", secure=get_settings().is_production, max_age=3600)
    return res


@router.post("/logout")
def logout() -> RedirectResponse:
    res = RedirectResponse("/offres", status_code=303)
    res.delete_cookie(COOKIE)
    return res


@router.get("/consent", response_class=HTMLResponse)
def consent_page(request: Request, user: User, next: str = ""):
    if not user:
        return RedirectResponse("/login?next=/consent", status_code=303)
    return render(request, "consent.html", user, next=safe_next(next, HOME.get(user["role"], "/offres")))


@router.post("/consent")
def consent_accept(user: Annotated[dict, Depends(require_role("student", "company", "admin", consent=False))],
                   db: Db, accept: Annotated[str, Form()] = "", next: Annotated[str, Form()] = ""):
    target = safe_next(next, HOME.get(user["role"], "/offres"))
    if accept != "yes":
        return back("/consent", err="Le consentement est nécessaire pour utiliser le service.")
    try:
        db.insert("consents", user["token"], {
            "profile_id": user["id"], "purpose": CONSENT_PURPOSE, "policy_version": CONSENT_POLICY_VERSION,
        })
    except SupabaseError as e:
        return back("/consent", err=str(e))
    return RedirectResponse(target, status_code=303)


# ------------------------------ offres ------------------------------


@router.get("/offres", response_class=HTMLResponse)
def offers(request: Request, user: User, db: Db, q: str = ""):
    token = user["token"] if user else None
    rows, error = [], ""
    try:
        rows = db.select("pfe_offers", token, status="eq.published", order="published_at.desc.nullslast", limit="60")
    except SupabaseError as e:
        error = str(e)
    needle = q.strip().lower()
    if needle:
        rows = [o for o in rows if needle in f"{o.get('title', '')} {o.get('city') or ''}".lower()]
    return render(request, "offers.html", user, offers=rows, error=error, q=q)


@router.get("/offres/{offer_id}", response_class=HTMLResponse)
def offer_detail(request: Request, offer_id: str, user: User, db: Db):
    token = user["token"] if user else None
    try:
        offer = load_offer(db, token, offer_id)
    except SupabaseError as e:
        return render(request, "offer.html", user, 503, offer=None, error=str(e))
    if not offer:
        raise HTTPException(404, "Offre introuvable")
    ctx: dict = {"offer": offer, "error": "", "result": None, "applied": False}
    if user and user["role"] == "student":
        try:
            rules, _cand, _cfg, result = score_for_student(db, token, user["id"], offer)
            ctx.update(result=result, rules=rules, status=skill_status(result, rules))
            ctx["applied"] = bool(db.select("applications", token, select="id", offer_id=f"eq.{offer_id}",
                                            student_id=f"eq.{user['id']}"))
        except (ScoringError, SupabaseError) as e:
            ctx["error"] = f"Score indisponible : {e}"
    return render(request, "offer.html", user, **ctx)


@router.get("/offres/{offer_id}/summary", response_class=HTMLResponse)
def offer_summary(request: Request, offer_id: str, user: User, db: Db):
    """Fragment HTMX : résumé IA de l'offre (repli : début de la description)."""
    offer = load_offer(db, user["token"] if user else None, offer_id)
    if not offer:
        raise HTTPException(404, "Offre introuvable")
    out = summarize_offer(offer["title"], offer.get("description") or "", request.app.state.cascade, request.app.state.llm_cache)
    return render(request, "partials/summary.html", user, summary=out)


@router.get("/offres/{offer_id}/advice", response_class=HTMLResponse)
def offer_advice(request: Request, offer_id: str, user: Annotated[dict, Depends(require_role("student"))], db: Db):
    """Fragment HTMX : conseils du coach (LLM avec repli local systématique)."""
    offer = load_offer(db, user["token"], offer_id)
    if not offer:
        raise HTTPException(404, "Offre introuvable")
    try:
        _rules, _cand, _cfg, result = score_for_student(db, user["token"], user["id"], offer)
    except (ScoringError, SupabaseError) as e:
        return render(request, "partials/advice.html", user, advice=None, error=str(e))
    advice = advise(result, offer["title"], request.app.state.cascade, request.app.state.llm_cache)
    return render(request, "partials/advice.html", user, advice=advice, error="")


@router.post("/offres/{offer_id}/whatif", response_class=HTMLResponse)
async def whatif(request: Request, offer_id: str, user: Annotated[dict, Depends(require_role("student"))], db: Db):
    form = await request.form()
    try:
        extra = max(0.0, min(120.0, float(form.get("extra_months") or 0)))
    except ValueError:
        extra = 0.0
    h = Hypothesis(
        skills=[str(s) for s in form.getlist("skills")], tasks=[str(t) for t in form.getlist("tasks")],
        cert_category=str(form.get("cert_category") or ""), extra_months=extra,
    )
    try:
        offer = load_offer(db, user["token"], offer_id)
        if not offer:
            raise HTTPException(404, "Offre introuvable")
        rules, candidate, cfg, _ = score_for_student(db, user["token"], user["id"], offer)
        sim = simulate(rules, candidate, h, cfg)
    except (ScoringError, SupabaseError) as e:
        return render(request, "partials/whatif.html", user, sim=None, error=str(e))
    return render(request, "partials/whatif.html", user, sim=sim, error="")


@router.post("/offres/{offer_id}/apply")
def apply(offer_id: str, user: Annotated[dict, Depends(require_role("student"))], db: Db):
    """Candidature : une ligne `applications` sous RLS. Aucun rejet automatique."""
    try:
        if not load_offer(db, user["token"], offer_id):
            raise HTTPException(404, "Offre introuvable")
        db.insert("applications", user["token"], {"offer_id": offer_id, "student_id": user["id"]})
    except SupabaseError as e:
        return back(f"/offres/{offer_id}", err=str(e))
    return back("/student/applications", msg="Candidature envoyée.")
