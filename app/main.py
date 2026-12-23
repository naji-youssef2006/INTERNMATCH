"""PFE-MATCH : FastAPI + Jinja2 + HTMX sur la base Supabase existante."""
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from starlette.exceptions import HTTPException

from app.config import get_settings
from app.deps import Redirect, get_supa  # noqa: F401  (get_supa : point d'override pour les tests)
from app.llm.cascade import LlmCascade
from app.llm.run import MemoryCache
from app.routers import company, public, student
from app.web import render


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title=settings.app_name)
    # Cascade et cache uniques : le disjoncteur garde son état entre les requêtes.
    app.state.cascade = LlmCascade(settings.llm_env())
    app.state.llm_cache = MemoryCache()

    @app.exception_handler(Redirect)
    async def _redirect(_: Request, exc: Redirect) -> RedirectResponse:
        return RedirectResponse(exc.url, status_code=303)

    @app.exception_handler(HTTPException)
    async def _http_error(request: Request, exc: HTTPException) -> HTMLResponse:
        return render(request, "error.html", None, exc.status_code, code=exc.status_code, detail=exc.detail)

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "app": settings.app_name}

    app.include_router(public.router)
    app.include_router(student.router)
    app.include_router(company.router)
    return app


app = create_app()


