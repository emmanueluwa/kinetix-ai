import asyncio
import logging
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import jwt
import redis.asyncio as redis
from fastapi import Depends, FastAPI, HTTPException, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token
from pydantic import BaseModel

from app.api.v1.endpoints import router as v1_router
from app.core.config import Settings, get_settings
from app.core.telemetry import configure_telemetry
from app.db.models import Base, create_engine_and_sessionmaker

logger = logging.getLogger(__name__)

_WEAK_SECRETS = {
    "",
    "change-me",
    "change-me-to-a-secure-random-string",
    "secret",
    "dev-secret",
}

_GOOGLE_ISSUERS = {"accounts.google.com", "https://accounts.google.com"}


class DevTokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user_id: uuid.UUID


class GoogleLoginRequest(BaseModel):
    id_token: str


class AuthTokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user_id: uuid.UUID
    email: str | None = None


def _get_signing_key(settings: Settings) -> str:
    secret = settings.secret_key.get_secret_value().strip()
    if settings.app_env == "production" and (
        len(secret) < 32 or secret.lower() in _WEAK_SECRETS
    ):
        raise RuntimeError(
            "SECRET_KEY must be set to a strong random secret (>=32 chars) in production."
        )
    return secret


def _verify_google_id_token_sync(raw_token: str, audience: str) -> dict[str, object]:
    claims = google_id_token.verify_oauth2_token(
        raw_token,
        google_requests.Request(),
        audience=audience,
    )
    if not isinstance(claims, dict):
        raise ValueError("Invalid token claims payload.")
    return claims


def create_app() -> FastAPI:
    settings = get_settings()
    _get_signing_key(settings)
    engine, session_factory = create_engine_and_sessionmaker()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.db_engine = engine
        app.state.session_factory = session_factory

        redis_client: redis.Redis | None = None
        try:
            redis_client = redis.from_url(
                settings.redis_url.get_secret_value(),
                encoding="utf-8",
                decode_responses=True,
                socket_connect_timeout=2.0,
                socket_timeout=2.0,
            )
            await redis_client.ping()
            app.state.redis = redis_client
        except Exception as exc:
            if redis_client is not None:
                await redis_client.aclose()
            app.state.redis = None
            logger.warning("Redis connection unavailable at startup: %s", exc)

        if settings.app_env == "development":
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)

        yield

        if app.state.redis is not None:
            await app.state.redis.aclose()
        await engine.dispose()

    is_prod = settings.app_env == "production"
    app = FastAPI(
        title=settings.app_name,
        version="0.1.0",
        debug=False if is_prod else settings.debug,
        docs_url=None if is_prod else "/docs",
        redoc_url=None if is_prod else "/redoc",
        openapi_url=None if is_prod else "/openapi.json",
        lifespan=lifespan,
    )

    configure_telemetry(app, settings, db_engine=engine)

    @app.middleware("http")
    async def security_headers_middleware(request: Request, call_next) -> Response:
        response: Response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault(
            "Referrer-Policy", "strict-origin-when-cross-origin"
        )
        if request.url.path.startswith("/api/v1/auth/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    app.include_router(v1_router)

    @app.post(
        "/api/v1/auth/google",
        response_model=AuthTokenResponse,
        tags=["auth"],
    )
    async def login_with_google(
        request: Request,
        body: GoogleLoginRequest,
        app_settings: Settings = Depends(get_settings),
    ) -> AuthTokenResponse:
        google_client_id = getattr(app_settings, "google_client_id", None)
        if not google_client_id:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Google Sign-In is not configured.",
            )

        token_str = body.id_token.strip()
        if not token_str or len(token_str) > 4096:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired Google ID token.",
            )

        try:
            claims = await asyncio.to_thread(
                _verify_google_id_token_sync,
                token_str,
                google_client_id,
            )
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired Google ID token.",
            ) from exc

        issuer = claims.get("iss")
        if issuer not in _GOOGLE_ISSUERS:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid Google token issuer.",
            )

        google_sub = claims.get("sub")
        if not isinstance(google_sub, str) or not google_sub:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Google token missing subject.",
            )

        email_verified = claims.get("email_verified") is True
        email = (
            claims.get("email")
            if email_verified and isinstance(claims.get("email"), str)
            else None
        )

        tenant_user_id = uuid.uuid5(uuid.NAMESPACE_DNS, f"google:{google_sub}")
        now = int(time.time())
        access_token = jwt.encode(
            {
                "sub": str(tenant_user_id),
                "email": email,
                "typ": "access",
                "iss": app_settings.app_name,
                "aud": app_settings.app_name,
                "iat": now,
                "exp": now + 3600,
            },
            _get_signing_key(app_settings),
            algorithm="HS256",
        )

        return AuthTokenResponse(
            access_token=access_token,
            user_id=tenant_user_id,
            email=email,
        )

    @app.get("/health", tags=["system"])
    async def healthcheck() -> dict[str, str]:
        return {"status": "ok", "service": settings.app_name}

    if settings.app_env == "development":

        @app.post("/dev/token", response_model=DevTokenResponse, tags=["dev"])
        async def issue_dev_token(user_id: uuid.UUID | None = None) -> DevTokenResponse:
            resolved_user_id = user_id or uuid.UUID(
                "11111111-1111-1111-1111-111111111111"
            )
            now = int(time.time())
            payload = {
                "sub": str(resolved_user_id),
                "email": "builder@kinetix.local",
                "typ": "access",
                "iss": settings.app_name,
                "aud": settings.app_name,
                "iat": now,
                "exp": now + 86_400,
            }
            token = jwt.encode(
                payload,
                _get_signing_key(settings),
                algorithm="HS256",
            )
            return DevTokenResponse(
                access_token=token,
                user_id=resolved_user_id,
            )

    return app


app = create_app()
