import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.deps import get_supa
from app.llm.cascade import LlmCascade
from app.llm.run import MemoryCache
from app.main import app
from app.supa import Supa
from tests.fakes import FakeSupabase

SETTINGS = Settings(NEXT_PUBLIC_SUPABASE_URL="https://x.supabase.test", NEXT_PUBLIC_SUPABASE_ANON_KEY="anon")


@pytest.fixture
def make_client():
    """Fabrique un client de test branché sur un faux Supabase ; la cascade LLM est coupée (aucun réseau)."""
    def factory(token: str | None = None, deny_writes: set[str] | None = None, cascade: LlmCascade | None = None):
        fake = FakeSupabase(deny_writes)
        app.dependency_overrides[get_supa] = lambda: Supa(SETTINGS, transport=fake.transport)
        app.state.cascade = cascade or LlmCascade({})
        app.state.llm_cache = MemoryCache()
        client = TestClient(app, follow_redirects=False)
        if token:
            client.cookies.set("pfe_token", token)
        client.fake = fake
        return client
    yield factory
    app.dependency_overrides.clear()
