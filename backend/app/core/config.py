from functools import lru_cache
from typing import Literal, Any

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # Application
    app_name: str = "Kinetix AI Coach"
    app_env: Literal["development", "staging", "production"] = "development"
    debug: bool = False
    secret_key: SecretStr = Field(..., min_length=16)

    # CORS Origins (comma-separated in env or list)
    allowed_origins: list[str] = ["http://localhost:3000"]

    # Database & Cache
    database_url: SecretStr
    redis_url: SecretStr

    # Object Storage (Cloudflare R2 / AWS S3)
    s3_endpoint_url: str
    s3_access_key_id: SecretStr
    s3_secret_access_key: SecretStr
    s3_bucket_name: str = "kinetix-private-uploads"
    s3_region: str = "auto"
    presigned_url_expiry_seconds: int = Field(default=300, ge=30, le=3600)

    # AI Providers (Primary + Failover)
    gemini_api_key: SecretStr
    openai_api_key: SecretStr | None = None
    primary_vision_model: str = "gemini-3.8-flash"
    fallback_vision_model: str = "openai:gpt-4o"

    # Rate Limiting (Requests per minute per user)
    ai_rate_limit_per_minute: int = Field(default=10, ge=1, le=600)

    # Observability (Pydantic Logfire / OpenTelemetry)
    logfire_token: SecretStr | None = None

    # xAI Grok configuration
    xai_api_key: SecretStr | None = Field(default=None)
    xai_model: str = Field(default="grok-4.7")
    ai_timeout_seconds: float = Field(default=45.0, ge=5.0, le=180.0)

    # Google Sign-In (OIDC ID Token verification) & Session JWTs
    google_client_id: str | None = None
    jwt_algorithm: str = "HS256"
    jwt_issuer: str = "kinetix-api"
    jwt_audience: str = "kinetix-client"
    access_token_expire_minutes: int = Field(default=60, ge=5, le=1440)
    session_cookie_name: str = "kinetix_session"
    session_cookie_domain: str | None = None
    session_cookie_samesite: Literal["lax", "strict", "none"] = "none"

    @field_validator("allowed_origins", mode="before")
    @classmethod
    def _parse_allowed_origins(cls, value: Any) -> list[str]:
        if isinstance(value, str):
            origins = [
                item.strip().rstrip("/") for item in value.split(",") if item.strip()
            ]
            return origins or ["http://localhost:3000"]
        if isinstance(value, list):
            return [
                str(item).strip().rstrip("/") for item in value if str(item).strip()
            ]
        return ["http://localhost:3000"]

    @field_validator("session_cookie_samesite", mode="before")
    @classmethod
    def _normalize_cookie_samesite(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip().lower()
        return value

    @model_validator(mode="after")
    def _validate_production_safety(self) -> "Settings":
        if self.app_env == "production":
            if self.debug:
                raise ValueError("DEBUG must be false in production.")
            if "*" in self.allowed_origins:
                raise ValueError(
                    "Wildcard '*' is not allowed in allowed_origins in production."
                )
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
