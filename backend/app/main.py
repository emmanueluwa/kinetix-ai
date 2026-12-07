import importlib
import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Any, Literal, cast

import valkey.asyncio as valkey
from fastapi import APIRouter, Depends, FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from app.core.config import Settings, get_settings
from app.core.security import (
    create_access_token,
    get_signing_key,
    verify_google_identity,
)
from app.core.telemetry import configure_telemetry
from app.db.models import Base, create_engine_and_sessionmaker
from app.services.ai_coach import AICoachService
from app.services.storage import ObjectStorageService
from app.services.vision_align import PhysiqueVisionNormalizer

logger = logging.getLogger(__name__)

_SameSitePolicy = Literal["lax", "strict", "none"]


def _load_v1_router() -> APIRouter:
    mod = importlib.import_module("app.api.v1.endpoints")
    router_obj = getattr(mod, "router", None)
    if not isinstance(router_obj, APIRouter):
        raise RuntimeError("app.api.v1.endpoints.router is not initialized.")
    return router_obj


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


class LogoutResponse(BaseModel):
    status: str = "logged_out"


def _normalize_samesite(raw_value: Any) -> _SameSitePolicy:
    if isinstance(raw_value, str):
        normalized = raw_value.strip().lower()
        if normalized in ("lax", "strict", "none"):
            return cast(_SameSitePolicy, normalized)
    return "none"


def _cookie_params(request: Request, app_settings: Settings) -> dict[str, Any]:
    cookie_name = str(getattr(app_settings, "session_cookie_name", "kinetix_session"))
    cookie_samesite = _normalize_samesite(getattr(app_settings, "session_cookie_samesite", "none"))
    cookie_domain = getattr(app_settings, "session_cookie_domain", None)
    is_https = request.url.scheme == "https" or app_settings.app_env != "development"
    secure = True if cookie_samesite == "none" else is_https
    return {
        "key": cookie_name,
        "path": "/",
        "domain": cookie_domain,
        "secure": secure,
        "httponly": True,
        "samesite": cookie_samesite,
    }


async def _close_service(service: Any | None) -> None:
    if service is None:
        return
    for attr_name in ("aclose", "close"):
        close_fn = getattr(service, attr_name, None)
        if callable(close_fn):
            result = close_fn()
            if hasattr(result, "__await__"):
                await result
            return


class _SecurityHeadersMiddleware:
    def __init__(self, asgi_app: Any) -> None:
        self.app = asgi_app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        path: str = scope.get("path", "")
        is_auth_path = path.startswith("/api/v1/auth/")

        async def send_with_headers(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                existing = {k.lower() for k, _ in headers}

                def set_default(name: bytes, value: bytes) -> None:
                    if name.lower() not in existing:
                        headers.append((name, value))

                set_default(b"x-content-type-options", b"nosniff")
                set_default(b"x-frame-options", b"DENY")
                set_default(b"referrer-policy", b"strict-origin-when-cross-origin")

                if is_auth_path:
                    headers = [(k, v) for k, v in headers if k.lower() != b"cache-control"]
                    headers.append((b"cache-control", b"no-store"))

                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)


def create_app() -> FastAPI:
    settings = get_settings()
    get_signing_key(settings)
    engine, session_factory = create_engine_and_sessionmaker()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.db_engine = engine
        app.state.session_factory = session_factory

        try:
            app.state.ai_coach = AICoachService(settings)
        except Exception as exc:
            app.state.ai_coach = None
            logger.warning("AICoachService initialization failed at startup: %s", exc)

        try:
            app.state.storage = ObjectStorageService(settings)
        except Exception as exc:
            app.state.storage = None
            logger.warning("ObjectStorageService initialization failed at startup: %s", exc)

        try:
            app.state.normalizer = PhysiqueVisionNormalizer()
        except Exception as exc:
            app.state.normalizer = None
            logger.warning(
                "PhysiqueVisionNormalizer initialization failed at startup: %s",
                exc,
            )

        valkey_client: valkey.Valkey | None = None
        try:
            from_url_fn = cast(Any, valkey.from_url)
            valkey_client = cast(
                valkey.Valkey,
                from_url_fn(
                    settings.effective_valkey_url.get_secret_value(),
                    encoding="utf-8",
                    decode_responses=True,
                    socket_connect_timeout=settings.valkey_socket_connect_timeout,
                    socket_timeout=settings.valkey_socket_timeout,
                    health_check_interval=settings.valkey_health_check_interval,
                ),
            )
            await valkey_client.ping()
            app.state.valkey = valkey_client
            app.state.redis = valkey_client
        except Exception as exc:
            if valkey_client is not None:
                await valkey_client.aclose()
            app.state.valkey = None
            app.state.redis = None
            logger.warning("Valkey connection unavailable at startup: %s", exc)

        if settings.app_env == "development":
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)

        try:
            yield
        finally:
            await _close_service(getattr(app.state, "normalizer", None))
            await _close_service(getattr(app.state, "ai_coach", None))
            await _close_service(getattr(app.state, "storage", None))
            active_client: valkey.Valkey | None = getattr(app.state, "valkey", None) or getattr(
                app.state, "redis", None
            )
            if active_client is not None:
                await active_client.aclose()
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
    app.add_middleware(_SecurityHeadersMiddleware)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app.post(
        "/api/v1/auth/google",
        response_model=AuthTokenResponse,
        tags=["auth"],
    )
    async def login_with_google(
        body: GoogleLoginRequest,
        request: Request,
        response: Response,
        app_settings: Annotated[Settings, Depends(get_settings)],
    ) -> AuthTokenResponse:
        valkey_client: valkey.Valkey | None = getattr(request.app.state, "valkey", None) or getattr(
            request.app.state, "redis", None
        )
        tenant_user_id, email = await verify_google_identity(
            body.id_token,
            app_settings,
            redis_client=valkey_client,
        )
        expires_in = max(60, int(getattr(app_settings, "access_token_expire_minutes", 60) * 60))
        access_token = create_access_token(
            user_id=tenant_user_id,
            email=email,
            settings=app_settings,
            expires_in_seconds=expires_in,
        )

        cookie_cfg = _cookie_params(request, app_settings)
        response.set_cookie(
            value=access_token,
            max_age=expires_in,
            expires=expires_in,
            **cookie_cfg,
        )

        return AuthTokenResponse(
            access_token=access_token,
            expires_in=expires_in,
            user_id=tenant_user_id,
            email=email,
        )

    @app.post(
        "/api/v1/auth/logout",
        response_model=LogoutResponse,
        tags=["auth"],
    )
    async def logout(
        request: Request,
        response: Response,
        app_settings: Annotated[Settings, Depends(get_settings)],
    ) -> LogoutResponse:
        cookie_cfg = _cookie_params(request, app_settings)
        response.delete_cookie(
            key=cookie_cfg["key"],
            path=cookie_cfg["path"],
            domain=cookie_cfg["domain"],
            secure=cookie_cfg["secure"],
            httponly=cookie_cfg["httponly"],
            samesite=cookie_cfg["samesite"],
        )
        return LogoutResponse()

    app.include_router(_load_v1_router())

    @app.get("/health", tags=["system"])
    async def healthcheck() -> dict[str, str]:
        return {"status": "ok", "service": settings.app_name}

    if settings.app_env == "development":

        @app.post("/dev/token", response_model=DevTokenResponse, tags=["dev"])
        async def issue_dev_token(
            user_id: uuid.UUID | None = None,
        ) -> DevTokenResponse:
            resolved_user_id = user_id or uuid.UUID("11111111-1111-1111-1111-111111111111")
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
