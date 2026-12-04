import asyncio
import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token
from pydantic import BaseModel

from app.core.config import Settings, get_settings
from app.core.security import create_access_token

auth_router = APIRouter(prefix="/api/v1/auth", tags=["auth"])

_GOOGLE_ISSUERS = {"://google.com", "https://://google.com"}


class GoogleLoginRequest(BaseModel):
    id_token: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int = 3600
    user_id: uuid.UUID
    email: str | None = None


def _verify_google_id_token(raw_token: str, client_id: str) -> dict[str, Any]:
    claims = google_id_token.verify_oauth2_token(
        raw_token,
        google_requests.Request(),
        audience=client_id,
        clock_skew_in_seconds=10,
    )
    if not isinstance(claims, dict):
        raise ValueError("Invalid token claims payload.")
    return claims


@auth_router.post("/google", response_model=TokenResponse)
async def login_with_google(
    body: GoogleLoginRequest,
    settings: Annotated[Settings, Depends(get_settings)],
) -> TokenResponse:
    google_client_id = (settings.google_client_id or "").strip()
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
            _verify_google_id_token,
            token_str,
            google_client_id,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired Google ID token.",
        ) from exc

    if claims.get("iss") not in _GOOGLE_ISSUERS:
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
    expires_in = 3600
    access_token = create_access_token(
        user_id=tenant_user_id,
        email=email,
        settings=settings,
        expires_in_seconds=expires_in,
    )

    return TokenResponse(
        access_token=access_token,
        expires_in=expires_in,
        user_id=tenant_user_id,
        email=email,
    )
