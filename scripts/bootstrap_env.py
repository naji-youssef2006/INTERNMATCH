from __future__ import annotations

import os

REQUIRED_VARS = ("SUPABASE_URL", "SUPABASE_ANON_KEY", "GROQ_API_KEY")


def missing_env_vars() -> list[str]:
    return [name for name in REQUIRED_VARS if not os.getenv(name)]
