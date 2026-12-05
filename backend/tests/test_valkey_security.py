from __future__ import annotations

import time
import uuid
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException, Request
from pydantic import SecretStr

from app.core.config import Settings
from app.core.security import (
    AuthenticatedUser,
    RateLimiter,
    enforce_ai_rate_limit,
    verify_google_identity,
)


def _make_settings(app_env: str = "production", limit: int = 2) -> Settings:
    return Settings(
        app_env=cast(Any, app_env),
        debug=False,
        secret_key=SecretStr("test-secret-key-at-least-32-chars-long"),
        database_url=SecretStr("sqlite+aiosqlite:///:memory:"),
        valkey_url=SecretStr("valkey://localhost:6379/0"),
        s3_endpoint_url="https://example.r2.cloudflarestorage.com",
        s3_access_key_id=SecretStr("test-access-key"),
        s3_secret_access_key=SecretStr("test-secret-key"),
        gemini_api_key=SecretStr("test-gemini-key"),
        google_client_id="test-client-id.apps.googleusercontent.com",
        ai_rate_limit_per_minute=limit,
    )


def _make_request(valkey_client: Any | None) -> Request:
    app = SimpleNamespace(state=SimpleNamespace(valkey=valkey_client, redis=valkey_client))
    return Request({"type": "http", "app": app, "headers": []})


@pytest.mark.asyncio
async def test_rate_limiter_enforces_quota() -> None:
    mock_valkey = MagicMock()
    mock_valkey.eval = AsyncMock(side_effect=[1, 2, 3])
    limiter = RateLimiter(cast(Any, mock_valkey))
    user_id = uuid.uuid4()

    await limiter.check_ai_quota(user_id, limit_per_minute=2)
    await limiter.check_ai_quota(user_id, limit_per_minute=2)

    with pytest.raises(HTTPException) as exc_info:
        await limiter.check_ai_quota(user_id, limit_per_minute=2)

    assert exc_info.value.status_code == 429
    assert exc_info.value.headers == {"Retry-After": "60"}


@pytest.mark.asyncio
async def test_enforce_ai_rate_limit_fails_closed_in_production() -> None:
    settings = _make_settings(app_env="production")
    user = AuthenticatedUser(user_id=uuid.uuid4())
    request = _make_request(valkey_client=None)

    with pytest.raises(HTTPException) as exc_info:
        await enforce_ai_rate_limit(request, user, settings)

    assert exc_info.value.status_code == 503


@pytest.mark.asyncio
async def test_enforce_ai_rate_limit_fails_closed_on_valkey_error() -> None:
    settings = _make_settings(app_env="production")
    user = AuthenticatedUser(user_id=uuid.uuid4())
    broken_valkey = MagicMock()
    broken_valkey.eval = AsyncMock(side_effect=ConnectionError("Valkey unreachable"))
    request = _make_request(valkey_client=broken_valkey)

    with pytest.raises(HTTPException) as exc_info:
        await enforce_ai_rate_limit(request, user, settings)

    assert exc_info.value.status_code == 503


@pytest.mark.asyncio
async def test_enforce_ai_rate_limit_fails_open_in_development() -> None:
    settings = _make_settings(app_env="development")
    user = AuthenticatedUser(user_id=uuid.uuid4())
    request = _make_request(valkey_client=None)

    await enforce_ai_rate_limit(request, user, settings)


@pytest.mark.asyncio
async def test_google_oidc_replay_protection_blocks_reused_jti() -> None:
    settings = _make_settings(app_env="production")
    mock_valkey = MagicMock()
    mock_valkey.set = AsyncMock(side_effect=[True, None])

    fake_claims = {
        "iss": "https://accounts.google.com",
        "sub": "google-user-123",
        "email": "athlete@example.com",
        "email_verified": True,
        "jti": "unique-google-jti-1",
        "exp": int(time.time()) + 300,
    }

    with patch("app.core.security._verify_google_id_token_sync", return_value=fake_claims):
        user_id, email = await verify_google_identity(
            "valid.token.here",
            settings,
            redis_client=cast(Any, mock_valkey),
        )
        assert email == "athlete@example.com"
        assert isinstance(user_id, uuid.UUID)

        with pytest.raises(HTTPException) as exc_info:
            await verify_google_identity(
                "valid.token.here",
                settings,
                redis_client=cast(Any, mock_valkey),
            )

        assert exc_info.value.status_code == 401
