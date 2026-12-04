import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

import redis.asyncio as redis
from fastapi import Depends, FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from app.api.v1.endpoints import router as v1_router
from app.core.config import Settings, get_settings
from app.core.security import (
    create_access_token,
    get_signing_key,
    verify_google_identity,
)
from app.core.telemetry import configure_telemetry
from app.db.models import Base, create_engine_and_sessionmaker

logger = logging.getLogger(__name__)


class DevTokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user_id: uuid.UUID


class GoogleLoginRequest(BaseModel):
    id_token: str


class AuthTokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int = 3600
    user_id: uuid.UUID
    email: str | None = None


def create_app() -> FastAPI:
    settings = get_settings()
    get_signing_key(settings)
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
        body: GoogleLoginRequest,
        app_settings: Annotated[Settings, Depends(get_settings)],
    ) -> AuthTokenResponse:
        tenant_user_id, email = await verify_google_identity(
            body.id_token, app_settings
        )
        expires_in = 3600
        access_token = create_access_token(
            user_id=tenant_user_id,
            email=email,
            settings=app_settings,
            expires_in_seconds=expires_in,
        )
        return AuthTokenResponse(
            access_token=access_token,
            expires_in=expires_in,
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
            token = create_access_token(
                user_id=resolved_user_id,
                email="builder@kinetix.local",
                settings=settings,
                expires_in_seconds=86_400,
            )
            return DevTokenResponse(
                access_token=token,
                user_id=resolved_user_id,
            )

    return app


app = create_app()
