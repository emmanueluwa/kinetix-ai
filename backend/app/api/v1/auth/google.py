import time
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token
import jwt
from pydantic import BaseModel

from app.core.config import Settings, get_settings

auth_router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


class GoogleLoginRequest(BaseModel):
    id_token: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user_id: uuid.UUID
    email: str | None = None


@auth_router.post("/google", response_model=TokenResponse)
async def login_with_google(
    body: GoogleLoginRequest,
    settings: Settings = Depends(get_settings),
) -> TokenResponse:
    if not settings.google_client_id:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google Sign-In is not configured.",
        )

    try:
        claims = google_id_token.verify_oauth2_token(
            body.id_token,
            google_requests.Request(),
            audience=settings.google_client_id,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired Google ID token.",
        ) from exc

    google_sub = claims.get("sub")
    if not isinstance(google_sub, str) or not google_sub:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google token missing subject.",
        )

    email_verified = claims.get("email_verified")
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
            "iat": now,
            "exp": now + 3600,
        },
        settings.secret_key.get_secret_value(),
        algorithm="HS256",
    )

    return TokenResponse(
        access_token=access_token,
        user_id=tenant_user_id,
        email=email,
    )
