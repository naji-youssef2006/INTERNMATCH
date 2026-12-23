"""Dépendances FastAPI : client Supabase, utilisateur courant, rôles, consentement, redirections."""
from __future__ import annotations

from typing import Annotated, Callable, Optional
from urllib.parse import quote

from fastapi import Depends, Request

from app.config import get_settings
from app.services import HOME, has_consent
from app.supa import Supa, SupabaseError

COOKIE = "pfe_token"


class Redirect(Exception):
    """Levée par une dépendance ; convertie en redirection 303 par le gestionnaire d'exception."""

    def __init__(self, url: str):
        self.url = url


def get_supa() -> Supa:
    return Supa(get_settings())


Db = Annotated[Supa, Depends(get_supa)]


def current_user(request: Request, db: Db) -> Optional[dict]:
    """Utilisateur du jeton (vérifié auprès de Supabase) + rôle lu dans `profiles` (même source que la RLS)."""
    token = request.cookies.get(COOKIE)
    user = db.get_user(token) if token else None
    if not user:
        return None
    role, name = "student", ""
    try:
        rows = db.select("profiles", token, select="id,role,full_name", id=f"eq.{user['id']}")
        if rows:
            role, name = rows[0]["role"], rows[0].get("full_name", "")
    except SupabaseError:
        pass
    return {"id": user["id"], "email": user.get("email", ""), "role": role, "full_name": name, "token": token}


User = Annotated[Optional[dict], Depends(current_user)]


def require_role(*roles: str, consent: bool = True) -> Callable:
    """Exige un rôle (et le consentement). Sans session : /login ; mauvais rôle : accueil du rôle."""

    def dep(request: Request, user: User, db: Db) -> dict:
        path = request.url.path
        if not user:
            raise Redirect(f"/login?next={quote(path)}")
        if user["role"] not in roles:
            raise Redirect(HOME.get(user["role"], "/offres"))
        if consent and not has_consent(db, user["token"], user["id"]):
            raise Redirect(f"/consent?next={quote(path)}")
        return user

    return dep
