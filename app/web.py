"""Rendu des templates et petits utilitaires d'interface."""
from __future__ import annotations

from pathlib import Path
from typing import Optional
from urllib.parse import quote

from fastapi import Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates

from app.scoring.engine import compatibility, display_score
from app.services import STATUS_FR

templates = Jinja2Templates(directory=str(Path(__file__).resolve().parent.parent / "templates"))
templates.env.globals.update(display_score=display_score, compatibility=compatibility, STATUS_FR=STATUS_FR)


def render(request: Request, template: str, user: Optional[dict], http_status: int = 200, **ctx) -> HTMLResponse:
    return templates.TemplateResponse(
        request, template, {"user": user, "msg": request.query_params.get("msg", ""), "err": request.query_params.get("err", ""), **ctx},
        status_code=http_status,
    )


def back(path: str, msg: str = "", err: str = "") -> RedirectResponse:
    """Redirection après POST (PRG) avec message d'information ou d'erreur."""
    sep = "&" if "?" in path else "?"
    if err:
        path += f"{sep}err={quote(err)}"
    elif msg:
        path += f"{sep}msg={quote(msg)}"
    return RedirectResponse(path, status_code=303)

