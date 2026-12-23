"""Configuration centralisée, lue depuis l'environnement ou `.env`.

Les noms de variables restent ceux du déploiement existant (Next.js) : ne pas les renommer.
Aucune clé ni secret par défaut. Les clés ne sont jamais affichées (repr=False).
"""
from functools import lru_cache

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# Variables lues par la cascade LLM (noms identiques à ceux de ref_nextjs).
LLM_ENV_KEYS = (
    "AI_PROVIDER", "AI_PROVIDERS", "AI_FALLBACK", "AI_EXTRACTION", "AI_COOLDOWN_MS", "AI_QUOTA_COOLDOWN_MS",
    "GEMINI_API_KEY", "GEMINI_MODEL", "GEMINI_FALLBACK_MODEL",
    "GROQ_API_KEY", "GROQ_MODEL", "GROQ_FALLBACK_MODEL",
    "MISTRAL_API_KEY", "MISTRAL_MODEL", "MISTRAL_FALLBACK_MODEL",
    "OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_FALLBACK_MODEL",
    "APP_BASE_URL",
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", populate_by_name=True)

    app_name: str = "PFE-MATCH"
    app_base_url: str = Field(default="", validation_alias="APP_BASE_URL")
    app_env: str = Field(default="development", validation_alias=AliasChoices("APP_ENV", "NODE_ENV"))

    supabase_url: str = Field(
        default="", validation_alias=AliasChoices("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL")
    )
    supabase_anon_key: str = Field(
        default="", repr=False, validation_alias=AliasChoices("NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_ANON_KEY")
    )
    supabase_service_role_key: str = Field(default="", repr=False, validation_alias="SUPABASE_SERVICE_ROLE_KEY")

    verification_enabled: bool = Field(default=False, validation_alias="VERIFICATION_ENABLED")

    # Accès entreprise : emails autorisés (non utilisé dans ce MVP, réservé à l'espace entreprise).
    company_emails: str = Field(default="", validation_alias="COMPANY_EMAILS")

    # Cascade LLM.
    ai_provider: str = Field(default="", validation_alias="AI_PROVIDER")
    ai_providers: str = Field(default="", validation_alias="AI_PROVIDERS")
    ai_fallback: str = Field(default="", validation_alias="AI_FALLBACK")
    ai_extraction: str = Field(default="", validation_alias="AI_EXTRACTION")
    ai_cooldown_ms: str = Field(default="", validation_alias="AI_COOLDOWN_MS")
    ai_quota_cooldown_ms: str = Field(default="", validation_alias="AI_QUOTA_COOLDOWN_MS")
    gemini_api_key: str = Field(default="", repr=False, validation_alias="GEMINI_API_KEY")
    gemini_model: str = Field(default="", validation_alias="GEMINI_MODEL")
    gemini_fallback_model: str = Field(default="", validation_alias="GEMINI_FALLBACK_MODEL")
    groq_api_key: str = Field(default="", repr=False, validation_alias="GROQ_API_KEY")
    groq_model: str = Field(default="", validation_alias="GROQ_MODEL")
    groq_fallback_model: str = Field(default="", validation_alias="GROQ_FALLBACK_MODEL")
    mistral_api_key: str = Field(default="", repr=False, validation_alias="MISTRAL_API_KEY")
    mistral_model: str = Field(default="", validation_alias="MISTRAL_MODEL")
    mistral_fallback_model: str = Field(default="", validation_alias="MISTRAL_FALLBACK_MODEL")
    openrouter_api_key: str = Field(default="", repr=False, validation_alias="OPENROUTER_API_KEY")
    openrouter_model: str = Field(default="", validation_alias="OPENROUTER_MODEL")
    openrouter_fallback_model: str = Field(default="", validation_alias="OPENROUTER_FALLBACK_MODEL")

    @property
    def is_production(self) -> bool:
        return self.app_env.strip().lower() == "production"

    def llm_env(self) -> dict[str, str]:
        """Variables de la cascade LLM sous leurs noms d'origine."""
        return {k: getattr(self, k.lower(), "") for k in LLM_ENV_KEYS}


@lru_cache
def get_settings() -> Settings:
    return Settings()


