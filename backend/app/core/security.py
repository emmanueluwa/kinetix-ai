import asyncio
import time
import uuid
from collections.abc import Awaitable
from typing import Annotated, Any, cast

import jwt
import valkey.asyncio as valkey
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token
from pydantic import BaseModel

from app.core.config import Settings, get_settings

bearer_scheme = HTTPBearer(auto_error=False)

_JWT_ALGORITHM = "HS256"
_ACCESS_TOKEN_TTL_SECONDS = 3600  # 1 hour
_STRICT_SECRET_ENVS = {"production", "staging"}

_WEAK_SECRETS = {
    "",
    "change-me",
    "change-me-to-a-secure-random-string",
    "secret",
    "dev-secret",
}

_GOOGLE_ISSUERS = {"accounts.google.com", "https://accounts.google.com"}

_SLIDING_WINDOW_LUA = """
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1])
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[3])
local count = redis.call('ZCARD', KEYS[1])
redis.call('EXPIRE', KEYS[1], ARGV[4])
return count
"""


class AuthenticatedUser(BaseModel):
    user_id: uuid.UUID
    email: str | None = None
    jti: str | None = None


def get_signing_key(settings: Settings) -> str:
    """Validate and return the normalized JWT HMAC signing key."""
    secret = settings.secret_key.get_secret_value().strip()
    if settings.app_env in _STRICT_SECRET_ENVS and (len(secret) < 32 or secret.lower() in _WEAK_SECRETS):
        raise RuntimeError("SECRET_KEY must be set to a strong random secret (>=32 chars) in production/staging.")
    return secret


def create_access_token(
    *,
    user_id: uuid.UUID,
    email: str | None,
    settings: Settings,
    expires_in_seconds: int = _ACCESS_TOKEN_TTL_SECONDS,
) -> str:
    """Mint a standardized Kinetix access JWT with strict claims and unique jti."""
    now = int(time.time())
    payload = {
        "jti": str(uuid.uuid4()),
        "sub": str(user_id),
        "email": email,
        "typ": "access",
        "iss": settings.app_name,
        "aud": settings.app_name,
        "iat": now,
        "exp": now + expires_in_seconds,
    }
    return jwt.encode(
        payload,
        get_signing_key(settings),
        algorithm=_JWT_ALGORITHM,
    )


def _verify_google_id_token_sync(raw_token: str, audience: str) -> dict[str, Any]:
    verify_fn: Any = google_id_token.verify_oauth2_token
    claims = verify_fn(
        raw_token,
        google_requests.Request(),
        audience=audience,
        clock_skew_in_seconds=10,
    )
    if not isinstance(claims, dict):
        raise ValueError("Invalid token claims payload.")
    return claims


async def verify_google_identity(
    raw_token: str,
    settings: Settings,
    redis_client: valkey.Valkey | None = None,
) -> tuple[uuid.UUID, str]:
    """Verify Google OIDC ID token, enforce single-use replay protection, and return (user_id, email)."""
    google_client_id = (settings.google_client_id or "").strip()
    if not google_client_id:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google Sign-In is not configured.",
        )

    token_str = raw_token.strip()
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

    issuer = str(claims.get("iss") or "").strip().rstrip("/")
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

    if claims.get("email_verified") is not True or not isinstance(claims.get("email"), str):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Verified Google email address is required.",
        )

    google_jti = claims.get("jti")
    google_exp = claims.get("exp")
    if redis_client is not None and isinstance(google_jti, str) and google_jti and isinstance(google_exp, (int, float)):
        ttl = max(60, int(google_exp) - int(time.time()) + 30)
        try:
            was_set = await redis_client.set(
                f"oauth:google:jti:{google_jti}",
                "1",
                ex=ttl,
                nx=True,
            )
            if not was_set:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Google credential has already been exchanged.",
                )
        except HTTPException:
            raise
        except Exception as exc:
            if settings.app_env == "production":
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Authentication replay protection unavailable.",
                ) from exc

    email = claims["email"].strip().lower()
    tenant_user_id = uuid.uuid5(uuid.NAMESPACE_DNS, f"google:{google_sub}")
    return tenant_user_id, email


def _extract_raw_token(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None,
    settings: Settings,
) -> str | None:
    if credentials and credentials.scheme.lower() == "bearer" and credentials.credentials:
        return credentials.credentials.strip()
    cookie_name = getattr(settings, "session_cookie_name", "kinetix_session")
    cookie_val = request.cookies.get(cookie_name)
    if isinstance(cookie_val, str) and cookie_val.strip():
        return cookie_val.strip()
    return None


async def get_current_user(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AuthenticatedUser:
    """Verify JWT from Authorization Bearer header or session cookie and extract tenant user_id."""
    token = _extract_raw_token(request, credentials, settings)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    try:
        payload = jwt.decode(
            token,
            get_signing_key(settings),
            algorithms=[_JWT_ALGORITHM],
            audience=settings.app_name,
            issuer=settings.app_name,
            leeway=10,
            options={"require": ["sub", "exp", "iat", "iss", "aud", "typ"]},
        )
        if payload.get("typ") != "access":
            raise jwt.InvalidTokenError("Invalid token type.")

        user_id = uuid.UUID(str(payload["sub"]))
        email_raw = payload.get("email")
        email = email_raw if isinstance(email_raw, str) else None
        jti_raw = payload.get("jti")
        jti = jti_raw if isinstance(jti_raw, str) else None
        return AuthenticatedUser(user_id=user_id, email=email, jti=jti)
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc


class RateLimiter:
    """Atomic sliding-window per-user rate limiter backed by Valkey."""

    def __init__(self, valkey_client: valkey.Valkey) -> None:
        self.valkey = valkey_client

    async def check_ai_quota(self, user_id: uuid.UUID, limit_per_minute: int) -> None:
        key = f"ratelimit:ai:{user_id}"
        now_ms = int(time.time() * 1000)
        window_start_ms = now_ms - 60_000
        member = f"{now_ms}:{uuid.uuid4().hex}"

        eval_coro = cast(
            Awaitable[Any],
            self.valkey.eval(
                _SLIDING_WINDOW_LUA,
                1,
                key,
                str(window_start_ms),
                str(now_ms),
                member,
                "65",
            ),
        )
        request_count = int(await eval_coro)
        if request_count > limit_per_minute:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"AI rate limit exceeded ({limit_per_minute} requests/minute). Try again shortly.",
                headers={"Retry-After": "60"},
            )


async def enforce_ai_rate_limit(
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> None:
    valkey_client: valkey.Valkey | None = getattr(request.app.state, "valkey", None)
    if valkey_client is None:
        valkey_client = getattr(request.app.state, "redis", None)
    if valkey_client is None:
        if settings.app_env == "production":
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Rate-limiting service unavailable.",
            )
        return

    try:
        limiter = RateLimiter(valkey_client)
        await limiter.check_ai_quota(user.user_id, settings.ai_rate_limit_per_minute)
    except HTTPException:
        raise
    except Exception as exc:
        if settings.app_env == "production":
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Rate-limiting check failed.",
            ) from exc
