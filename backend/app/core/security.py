import time
import uuid
from typing import Annotated

import jwt
import redis.asyncio as redis
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel

from app.core.config import Settings, get_settings

bearer_scheme = HTTPBearer(auto_error=True)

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


async def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(bearer_scheme)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AuthenticatedUser:
    """Verify JWT Bearer token and extract tenant user_id."""
    token = credentials.credentials
    try:
        payload = jwt.decode(
            token,
            settings.secret_key.get_secret_value(),
            algorithms=["HS256"],
            options={"require": ["sub", "exp"]},
        )
        user_id = uuid.UUID(str(payload["sub"]))
        email_raw = payload.get("email")
        email = email_raw if isinstance(email_raw, str) else None
        return AuthenticatedUser(user_id=user_id, email=email)
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc


class RateLimiter:
    """Atomic sliding-window per-user rate limiter backed by Redis."""

    def __init__(self, redis_client: redis.Redis) -> None:
        self.redis = redis_client

    async def check_ai_quota(self, user_id: uuid.UUID, limit_per_minute: int) -> None:
        key = f"ratelimit:ai:{user_id}"
        now_ms = int(time.time() * 1000)
        window_start_ms = now_ms - 60_000
        member = f"{now_ms}:{uuid.uuid4().hex[:8]}"

        request_count = int(
            await self.redis.eval(
                _SLIDING_WINDOW_LUA,
                1,
                key,
                str(window_start_ms),
                str(now_ms),
                member,
                "65",
            )
        )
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
    redis_client: redis.Redis | None = getattr(request.app.state, "redis", None)
    if redis_client is None:
        if settings.app_env == "production":
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Rate-limiting service unavailable.",
            )
        return

    try:
        limiter = RateLimiter(redis_client)
        await limiter.check_ai_quota(user.user_id, settings.ai_rate_limit_per_minute)
    except HTTPException:
        raise
    except Exception as exc:
        if settings.app_env == "production":
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Rate-limiting check failed.",
            ) from exc
