from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

import jwt
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from google.auth.transport import requests
from google.oauth2 import id_token
from pydantic import BaseModel

from app.core.config import Settings, get_settings

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])
bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthenticatedUser:
    id: str
    email: str
    name: str | None = None
    google_sub: str | None = None


class GoogleAuthRequest(BaseModel):
    id_token: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


def create_access_token(user_id: str, email: str, settings: Settings) -> str:
    now = datetime.now(UTC)
    payload = {
        "sub": user_id,
        "email": email,
        "typ": "access",
        "iss": settings.jwt_issuer,
        "aud": settings.jwt_audience,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(hours=1)).timestamp()),
    }
    return jwt.encode(
        payload,
        settings.secret_key.get_secret_value(),
        algorithm="HS256",
    )


async def get_or_create_user(
    email: str,
    name: str | None = None,
    google_sub: str | None = None,
) -> AuthenticatedUser:
    # Replace this helper with your UserProfile / database lookup when wiring DB persistence.
    return AuthenticatedUser(
        id=google_sub or email,
        email=email,
        name=name,
        google_sub=google_sub,
    )


@router.post("/google", response_model=TokenResponse)
async def google_login(
    body: GoogleAuthRequest,
    settings: Annotated[Settings, Depends(get_settings)],
) -> TokenResponse:
    verify_fn: Any = id_token.verify_oauth2_token
    try:
        idinfo: dict[str, Any] = verify_fn(
            body.id_token,
            requests.Request(),
            settings.google_client_id,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid Google ID token.",
        ) from exc

    if not idinfo.get("email_verified"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google email is not verified.",
        )

    user = await get_or_create_user(
        email=str(idinfo["email"]),
        name=idinfo.get("name"),
        google_sub=idinfo.get("sub"),
    )
    token = create_access_token(str(user.id), user.email, settings)
    return TokenResponse(access_token=token)


async def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    if not credentials or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing authentication token.",
        )
    try:
        payload: dict[str, Any] = jwt.decode(
            credentials.credentials,
            settings.secret_key.get_secret_value(),
            algorithms=["HS256"],
            issuer=settings.jwt_issuer,
            audience=settings.jwt_audience,
        )
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token.",
        ) from exc
    return payload
