import asyncio
import json
import logging
import posixpath
import re
import time
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal, cast

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.core.config import Settings, get_settings
from app.core.security import (
    AuthenticatedUser,
    enforce_ai_rate_limit,
    get_current_user,
)
from app.db.models import DailyWorkoutPlan, PhotoRole, PhysiquePhoto, UserProfile
from app.services.ai_coach import (
    AICoachService,
    PhysiqueAssessment,
    WorkoutPlanOutput,
)
from app.services.storage import ObjectStorageService
from app.services.vision_align import PhysiqueVisionNormalizer

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1", tags=["kinetix-v1"])

MAX_RAW_UPLOAD_BYTES = 12 * 1024 * 1024  # 12 MiB
_WORKOUT_CTX_CACHE_TTL_SECONDS = 60
_WORKOUT_CTX_LOCK_TTL_SECONDS = 5
_MAX_CONCURRENT_STORAGE_OPS = 8
_STORAGE_SEMAPHORE = asyncio.Semaphore(_MAX_CONCURRENT_STORAGE_OPS)
_PRESIGN_READ_CACHE_TTL_SECONDS = 240.0
_PRESIGN_READ_CACHE_MAX_ENTRIES = 2048
_ALLOWED_UPLOAD_CONTENT_TYPES: dict[str, str] = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "jpg",
    "image/webp": "webp",
}
_RAW_OBJECT_KEY_RE = re.compile(r"^users/[0-9a-fA-F-]{36}/raw/[0-9a-fA-F-]{36}\.(jpg|webp)$")


async def get_db_session(request: Request) -> Any:
    session_factory = getattr(request.app.state, "session_factory", None)
    if session_factory is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Database session factory is not initialized.",
        )
    async with session_factory() as session:
        yield session


def get_storage(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> ObjectStorageService:
    storage: ObjectStorageService | None = getattr(request.app.state, "storage", None)
    if storage is None:
        storage = ObjectStorageService(settings)
        request.app.state.storage = storage
    return storage


def get_normalizer(request: Request) -> PhysiqueVisionNormalizer:
    normalizer: PhysiqueVisionNormalizer | None = getattr(request.app.state, "normalizer", None)
    if normalizer is None:
        normalizer = PhysiqueVisionNormalizer()
        request.app.state.normalizer = normalizer
    return normalizer


def get_ai_coach(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> AICoachService:
    coach: AICoachService | None = getattr(request.app.state, "ai_coach", None)
    if coach is None:
        coach = AICoachService(settings)
        request.app.state.ai_coach = coach
    return coach


async def _run_storage(fn: Any, *args: Any, **kwargs: Any) -> Any:
    async with _STORAGE_SEMAPHORE:
        return await asyncio.to_thread(fn, *args, **kwargs)


def _get_presign_cache(
    storage: ObjectStorageService,
) -> dict[str, tuple[float, str]]:
    raw_cache = getattr(storage, "_presign_read_cache", None)
    if isinstance(raw_cache, dict):
        return cast(dict[str, tuple[float, str]], raw_cache)
    cache: dict[str, tuple[float, str]] = {}
    cast(Any, storage)._presign_read_cache = cache
    return cache


async def _get_presigned_read_url_cached(storage: ObjectStorageService, object_key: str) -> str:
    cache = _get_presign_cache(storage)
    now = time.monotonic()
    cached = cache.get(object_key)
    if (
        isinstance(cached, tuple)
        and len(cached) == 2
        and isinstance(cached[0], (int, float))
        and isinstance(cached[1], str)
        and cached[0] > now
    ):
        return cached[1]

    url = cast(str, await _run_storage(storage.create_presigned_read_url, object_key))
    if len(cache) >= _PRESIGN_READ_CACHE_MAX_ENTRIES:
        expired_keys = [
            k
            for k, entry in cache.items()
            if not (
                isinstance(entry, tuple) and len(entry) == 2 and isinstance(entry[0], (int, float)) and entry[0] > now
            )
        ]
        for k in expired_keys:
            cache.pop(k, None)
        if len(cache) >= _PRESIGN_READ_CACHE_MAX_ENTRIES:
            oldest_key = next(iter(cache))
            cache.pop(oldest_key, None)

    cache[object_key] = (now + _PRESIGN_READ_CACHE_TTL_SECONDS, url)
    return url


def _invalidate_presigned_read_url(storage: ObjectStorageService, object_key: str) -> None:
    cache = getattr(storage, "_presign_read_cache", None)
    if isinstance(cache, dict):
        cache.pop(object_key, None)


def _get_valkey_client(request: Request) -> Any | None:
    return getattr(request.app.state, "valkey", None) or getattr(request.app.state, "redis", None)


def _workout_ctx_cache_key(user_id: uuid.UUID, target_date: date) -> str:
    return f"kinetix:workout_ctx:{user_id}:{target_date.isoformat()}"


def _workout_ctx_lock_key(cache_key: str) -> str:
    return f"{cache_key}:lock"


async def _read_cached_workout_ctx(
    valkey_client: Any | None,
    cache_key: str,
) -> dict[str, Any] | None:
    if valkey_client is None:
        return None
    try:
        raw = await valkey_client.get(cache_key)
        if not raw:
            return None
        parsed = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
        return parsed if isinstance(parsed, dict) else None
    except Exception as exc:
        logger.debug("Valkey cache read failed for %s: %s", cache_key, exc)
        return None


async def _write_cached_workout_ctx(
    valkey_client: Any | None,
    cache_key: str,
    payload: dict[str, Any],
) -> None:
    if valkey_client is None:
        return
    try:
        serialized = json.dumps(payload, default=str)
        await valkey_client.set(cache_key, serialized, ex=_WORKOUT_CTX_CACHE_TTL_SECONDS)
    except Exception as exc:
        logger.debug("Valkey cache write failed for %s: %s", cache_key, exc)


async def _acquire_ctx_lock(
    valkey_client: Any | None,
    lock_key: str,
    token: str,
) -> bool:
    if valkey_client is None:
        return True
    try:
        acquired = await valkey_client.set(lock_key, token, ex=_WORKOUT_CTX_LOCK_TTL_SECONDS, nx=True)
        return bool(acquired)
    except Exception as exc:
        logger.debug("Valkey lock acquire failed for %s: %s", lock_key, exc)
        return True


async def _release_ctx_lock(
    valkey_client: Any | None,
    lock_key: str,
    token: str,
) -> None:
    if valkey_client is None:
        return
    try:
        current = await valkey_client.get(lock_key)
        if current == token:
            await valkey_client.delete(lock_key)
    except Exception as exc:
        logger.debug("Valkey lock release failed for %s: %s", lock_key, exc)


async def _invalidate_workout_ctx(
    valkey_client: Any | None,
    user_id: uuid.UUID,
    target_date: date | None = None,
) -> None:
    if valkey_client is None:
        return
    day = target_date or date.today()
    cache_key = _workout_ctx_cache_key(user_id, day)
    try:
        await valkey_client.delete(cache_key)
    except Exception as exc:
        logger.debug("Valkey cache invalidate failed for %s: %s", cache_key, exc)


def _validate_tenant_raw_object_key(object_key: str, user_id: uuid.UUID) -> str:
    cleaned = object_key.strip()
    if "\\" in cleaned or ".." in cleaned:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid storage object key.",
        )
    normalized = posixpath.normpath(cleaned)
    expected_prefix = f"users/{user_id}/raw/"
    if normalized != cleaned or not normalized.startswith(expected_prefix) or not _RAW_OBJECT_KEY_RE.match(normalized):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied to storage key outside tenant boundary.",
        )
    return normalized


class SavedWorkoutItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=100)
    name: str = Field(..., min_length=1, max_length=120)
    description: str = Field(default="", max_length=500)


class ProfileUpsertRequest(BaseModel):
    goal_summary: str = Field(default="Build lean muscle and reduce body fat", max_length=500)
    preferred_style: str = Field(default="hypertrophy", max_length=100)
    available_equipment: list[str] = Field(default_factory=lambda: ["dumbbells", "pull-up bar", "bench"])
    injuries_or_constraints: str | None = Field(default=None, max_length=500)
    days_per_week: int = Field(default=4, ge=1, le=7)
    saved_workouts: list[SavedWorkoutItem] = Field(default_factory=list)


class ProfileResponse(BaseModel):
    user_id: uuid.UUID
    goal_summary: str
    preferred_style: str
    available_equipment: list[str]
    injuries_or_constraints: str | None
    days_per_week: int
    saved_workouts: list[SavedWorkoutItem] = Field(default_factory=list)
    baseline_photo_id: uuid.UUID | None
    goal_photo_id: uuid.UUID | None


class PresignUploadRequest(BaseModel):
    content_type: str = Field(default="image/jpeg", pattern="^image/(jpeg|png|webp)$")


class PresignUploadResponse(BaseModel):
    object_key: str
    upload_url: str
    expires_in: int


class DirectPhotoUploadResponse(BaseModel):
    object_key: str


class ProcessPhotoRequest(BaseModel):
    object_key: str
    role: PhotoRole
    weight_kg: float | None = Field(default=None, gt=20, lt=350)
    user_notes: str | None = Field(default=None, max_length=500)


class PhotoAnalysisResponse(BaseModel):
    photo_id: uuid.UUID
    role: PhotoRole
    aligned_preview_url: str
    pose_detected: bool
    shoulder_to_waist_ratio: float | None
    waist_to_hip_ratio: float | None
    ai_analysis: dict[str, Any] | None


class PhotoHistoryEntryResponse(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID
    pose_label: str
    notes: str | None = None
    preview_url: str
    days_since_previous: int | None = None
    created_at: datetime
    assessment: dict[str, Any]


class PhotoHistoryResponse(BaseModel):
    total: int
    checkins: list[PhotoHistoryEntryResponse]


class DailyWorkoutResponse(BaseModel):
    plan_id: uuid.UUID
    plan_date: date
    session_number: int = 1
    focus_area: str
    rationale: str
    tasks: list[dict[str, Any]]
    completed: bool


class GenerateWorkoutRequest(BaseModel):
    regenerate: bool = False
    new_session: bool = False
    session_request: str | None = Field(default=None, max_length=500)


class TaskCompletionRequest(BaseModel):
    completed: bool


class ActivateSavedWorkoutRequest(BaseModel):
    saved_workout_id: str | None = Field(default=None, max_length=120)
    name: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    new_session: bool = True


def _serialize_workout_plan(plan: DailyWorkoutPlan) -> DailyWorkoutResponse:
    return DailyWorkoutResponse(
        plan_id=plan.id,
        plan_date=plan.plan_date,
        session_number=getattr(plan, "session_number", 1) or 1,
        focus_area=plan.focus_area,
        rationale=plan.rationale,
        tasks=plan.tasks,
        completed=plan.completed,
    )


def _serialize_profile(profile: UserProfile) -> ProfileResponse:
    raw_saved = profile.saved_workouts if isinstance(profile.saved_workouts, list) else []
    saved_items = [SavedWorkoutItem.model_validate(item) for item in raw_saved]
    return ProfileResponse(
        user_id=profile.user_id,
        goal_summary=profile.goal_summary,
        preferred_style=profile.preferred_style,
        available_equipment=profile.available_equipment,
        injuries_or_constraints=profile.injuries_or_constraints,
        days_per_week=profile.days_per_week,
        saved_workouts=saved_items,
        baseline_photo_id=profile.baseline_photo_id,
        goal_photo_id=profile.goal_photo_id,
    )


async def _get_day_plans(db: AsyncSession, user_id: uuid.UUID, target_date: date) -> list[DailyWorkoutPlan]:
    stmt = (
        select(DailyWorkoutPlan)
        .where(
            DailyWorkoutPlan.user_id == user_id,
            DailyWorkoutPlan.plan_date == target_date,
        )
        .order_by(
            DailyWorkoutPlan.session_number.asc(),
            DailyWorkoutPlan.created_at.asc(),
        )
    )
    return list((await db.execute(stmt)).scalars().all())


async def _next_session_number(db: AsyncSession, user_id: uuid.UUID, target_date: date) -> int:
    stmt = select(func.coalesce(func.max(DailyWorkoutPlan.session_number), 0)).where(
        DailyWorkoutPlan.user_id == user_id,
        DailyWorkoutPlan.plan_date == target_date,
    )
    current_max = (await db.execute(stmt)).scalar_one()
    return int(current_max) + 1


def _build_tasks_from_saved_workout(
    name: str,
    description: str,
    equipment: list[str],
) -> list[dict[str, Any]]:
    equip_label = ", ".join(equipment) if equipment else "As prescribed"
    lines = [line.strip(" -•\t") for line in (description or "").splitlines() if line.strip(" -•\t")]

    if len(lines) > 1:
        return [
            {
                "exercise_name": line[:120],
                "target_muscle": name[:80],
                "equipment_used": equip_label,
                "sets": 1,
                "rep_range": "As planned",
                "rest_seconds": 60,
                "execution_cue": "Complete according to your saved template.",
                "completed": False,
            }
            for line in lines
        ]

    return [
        {
            "exercise_name": name[:120],
            "target_muscle": name[:80],
            "equipment_used": equip_label,
            "sets": 1,
            "rep_range": "Full session",
            "rest_seconds": 0,
            "execution_cue": (
                description.strip()[:300]
                if description and description.strip()
                else "Follow your saved workout routine."
            ),
            "completed": False,
        }
    ]


@router.get(
    "/workouts/today",
    response_model=list[DailyWorkoutResponse],
)
async def list_todays_workouts(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[DailyWorkoutResponse]:
    plans = await _get_day_plans(db, user.user_id, date.today())
    return [_serialize_workout_plan(p) for p in plans]


@router.delete(
    "/workouts/{plan_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_workout_plan(
    plan_id: uuid.UUID,
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> None:
    plan = await db.get(DailyWorkoutPlan, plan_id)
    if plan is None or plan.user_id != user.user_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Workout plan not found.",
        )

    plan_date = plan.plan_date
    await db.delete(plan)
    await db.commit()
    await _invalidate_workout_ctx(_get_valkey_client(request), user.user_id, plan_date)


@router.post(
    "/workouts/from-saved",
    response_model=DailyWorkoutResponse,
)
async def activate_saved_workout(
    body: ActivateSavedWorkoutRequest,
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> DailyWorkoutResponse:
    today = date.today()
    profile = await _get_or_create_profile(db, user.user_id, flush_only=True)
    saved_list = profile.saved_workouts or []

    matched: dict[str, Any] | None = None
    if body.saved_workout_id:
        matched = next(
            (item for item in saved_list if isinstance(item, dict) and item.get("id") == body.saved_workout_id),
            None,
        )

    workout_name = (body.name or "").strip() or (str(matched.get("name")).strip() if matched else "")
    if not workout_name:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Saved workout not found.",
        )

    workout_description = (
        body.description.strip()
        if body.description is not None
        else (str(matched.get("description") or "").strip() if matched else "")
    )

    serialized_tasks = _build_tasks_from_saved_workout(
        name=workout_name,
        description=workout_description,
        equipment=profile.available_equipment or [],
    )
    rationale = (
        workout_description or f"Loaded directly from your saved workout '{workout_name}' without AI regeneration."
    )

    existing_plans = await _get_day_plans(db, user.user_id, today)

    if not body.new_session and existing_plans:
        target_plan = existing_plans[-1]
        target_plan.focus_area = workout_name[:120]
        target_plan.rationale = rationale
        target_plan.tasks = serialized_tasks
        target_plan.completed = False
        flag_modified(target_plan, "tasks")
        await db.commit()
        await db.refresh(target_plan)
        plan = target_plan
    else:
        next_num = await _next_session_number(db, user.user_id, today)
        plan = DailyWorkoutPlan(
            user_id=user.user_id,
            plan_date=today,
            session_number=next_num,
            focus_area=workout_name[:120],
            rationale=rationale,
            tasks=serialized_tasks,
            completed=False,
        )
        db.add(plan)
        await db.commit()
        await db.refresh(plan)

    await _invalidate_workout_ctx(_get_valkey_client(request), user.user_id, today)
    return _serialize_workout_plan(plan)


async def _compute_adherence_summary(db: AsyncSession, user_id: uuid.UUID) -> str:
    cutoff = date.today() - timedelta(days=14)
    stmt = (
        select(DailyWorkoutPlan)
        .where(
            DailyWorkoutPlan.user_id == user_id,
            DailyWorkoutPlan.plan_date >= cutoff,
        )
        .order_by(
            DailyWorkoutPlan.plan_date.desc(),
            DailyWorkoutPlan.session_number.desc(),
        )
        .limit(28)
    )
    rows = (await db.execute(stmt)).scalars().all()
    if not rows:
        return "No workout plans recorded in the last 14 days."

    total_tasks = 0
    completed_tasks = 0
    active_sessions = 0
    for plan in rows:
        tasks = plan.tasks if isinstance(plan.tasks, list) else []
        done_in_plan = sum(1 for t in tasks if isinstance(t, dict) and bool(t.get("completed")))
        total_tasks += len(tasks)
        completed_tasks += done_in_plan
        if done_in_plan > 0 or plan.completed:
            active_sessions += 1

    pct = round((completed_tasks / total_tasks) * 100) if total_tasks else 0
    return (
        f"{len(rows)} plans over last 14 days, {active_sessions} with completed work; "
        f"{completed_tasks}/{total_tasks} tasks completed ({pct}% adherence)."
    )


async def _fetch_latest_photo_read(session_factory: Any, user_id: uuid.UUID) -> PhysiquePhoto | None:
    async with session_factory() as read_db:
        stmt = (
            select(PhysiquePhoto)
            .where(PhysiquePhoto.user_id == user_id)
            .order_by(PhysiquePhoto.created_at.desc())
            .limit(1)
        )
        result = (await read_db.execute(stmt)).scalar_one_or_none()
        return cast(PhysiquePhoto | None, result)


async def _fetch_latest_analyzed_photo_read(session_factory: Any, user_id: uuid.UUID) -> PhysiquePhoto | None:
    async with session_factory() as read_db:
        stmt = (
            select(PhysiquePhoto)
            .where(
                PhysiquePhoto.user_id == user_id,
                PhysiquePhoto.ai_analysis.is_not(None),
            )
            .order_by(PhysiquePhoto.created_at.desc())
            .limit(1)
        )
        result = (await read_db.execute(stmt)).scalar_one_or_none()
        return cast(PhysiquePhoto | None, result)


async def _fetch_baseline_photo_read(
    session_factory: Any, user_id: uuid.UUID, photo_id: uuid.UUID
) -> PhysiquePhoto | None:
    async with session_factory() as read_db:
        stmt = select(PhysiquePhoto).where(
            PhysiquePhoto.id == photo_id,
            PhysiquePhoto.user_id == user_id,
        )
        result = (await read_db.execute(stmt)).scalar_one_or_none()
        return cast(PhysiquePhoto | None, result)


async def _fetch_adherence_read(session_factory: Any, user_id: uuid.UUID) -> str:
    async with session_factory() as read_db:
        return await _compute_adherence_summary(read_db, user_id)


async def _get_or_create_profile(db: AsyncSession, user_id: uuid.UUID, *, flush_only: bool = False) -> UserProfile:
    profile = await db.get(UserProfile, user_id)
    if profile is None:
        profile = UserProfile(user_id=user_id)
        db.add(profile)
        if flush_only:
            await db.flush()
        else:
            await db.commit()
            await db.refresh(profile)
    return profile


def _normalize_saved_workouts(
    items: list[SavedWorkoutItem],
) -> list[dict[str, str]]:
    normalized: list[dict[str, str]] = []
    for item in items:
        clean_name = item.name.strip()
        if not clean_name:
            continue
        normalized.append(
            {
                "id": item.id.strip() or str(uuid.uuid4()),
                "name": clean_name,
                "description": item.description.strip(),
            }
        )
    return normalized


def _normalize_photo_pipeline(
    storage: ObjectStorageService,
    normalizer: PhysiqueVisionNormalizer,
    raw_bytes: bytes,
) -> Any:
    return normalizer.normalize_and_measure(raw_bytes)


@router.get("/profile", response_model=ProfileResponse)
async def get_profile(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> ProfileResponse:
    profile = await _get_or_create_profile(db, user.user_id)
    return _serialize_profile(profile)


@router.put("/profile", response_model=ProfileResponse)
async def upsert_profile(
    body: ProfileUpsertRequest,
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> ProfileResponse:
    profile = await _get_or_create_profile(db, user.user_id, flush_only=True)
    profile.goal_summary = body.goal_summary
    profile.preferred_style = body.preferred_style
    profile.available_equipment = body.available_equipment
    profile.injuries_or_constraints = body.injuries_or_constraints
    profile.days_per_week = body.days_per_week
    profile.saved_workouts = _normalize_saved_workouts(body.saved_workouts)

    await db.commit()
    await db.refresh(profile)
    await _invalidate_workout_ctx(_get_valkey_client(request), user.user_id)
    return _serialize_profile(profile)


@router.delete(
    "/profile/saved-workouts/{workout_id}",
    response_model=ProfileResponse,
)
async def delete_saved_workout(
    workout_id: str,
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> ProfileResponse:
    target_id = workout_id.strip()
    if not target_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Saved workout ID is required.",
        )

    profile = await _get_or_create_profile(db, user.user_id, flush_only=True)
    current_items = profile.saved_workouts if isinstance(profile.saved_workouts, list) else []
    filtered_items = [
        item for item in current_items if not (isinstance(item, dict) and str(item.get("id", "")).strip() == target_id)
    ]

    if len(filtered_items) == len(current_items):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Saved workout not found.",
        )

    profile.saved_workouts = filtered_items
    flag_modified(profile, "saved_workouts")
    await db.commit()
    await db.refresh(profile)
    await _invalidate_workout_ctx(_get_valkey_client(request), user.user_id)
    return _serialize_profile(profile)


@router.post("/photos/upload", response_model=DirectPhotoUploadResponse)
async def upload_raw_photo(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    storage: Annotated[ObjectStorageService, Depends(get_storage)],
    file: UploadFile = File(...),
) -> DirectPhotoUploadResponse:
    normalized_type = (file.content_type or "").split(";", 1)[0].strip().lower()
    ext = _ALLOWED_UPLOAD_CONTENT_TYPES.get(normalized_type)
    if ext is None:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Unsupported image format. Use JPEG, PNG, or WebP.",
        )

    raw_bytes = await file.read(MAX_RAW_UPLOAD_BYTES + 1)
    if not raw_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded photo file is empty.",
        )
    if len(raw_bytes) > MAX_RAW_UPLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Photo exceeds maximum size of 12 MiB.",
        )

    object_key = f"users/{user.user_id}/raw/{uuid.uuid4()}.{ext}"
    await _run_storage(storage.upload_bytes, object_key, raw_bytes, content_type=normalized_type)
    return DirectPhotoUploadResponse(object_key=object_key)


@router.post("/photos/presign", response_model=PresignUploadResponse)
async def create_photo_upload_url(
    body: PresignUploadRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    storage: Annotated[ObjectStorageService, Depends(get_storage)],
) -> PresignUploadResponse:
    result = await _run_storage(
        storage.create_presigned_upload,
        user_id=user.user_id,
        category="raw",
        content_type=body.content_type,
    )
    return PresignUploadResponse(
        object_key=result.object_key,
        upload_url=result.upload_url,
        expires_in=result.expires_in,
    )


@router.post(
    "/photos/process",
    response_model=PhotoAnalysisResponse,
    dependencies=[Depends(enforce_ai_rate_limit)],
)
async def process_and_analyze_photo(
    body: ProcessPhotoRequest,
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    storage: Annotated[ObjectStorageService, Depends(get_storage)],
    normalizer: Annotated[PhysiqueVisionNormalizer, Depends(get_normalizer)],
    coach: Annotated[AICoachService, Depends(get_ai_coach)],
) -> PhotoAnalysisResponse:
    validated_key = _validate_tenant_raw_object_key(body.object_key, user.user_id)

    profile = await _get_or_create_profile(db, user.user_id, flush_only=True)

    try:
        raw_bytes = await _run_storage(storage.download_bytes, validated_key)
    except Exception as exc:
        logger.warning(
            "Failed to download raw photo %s for user %s: %s",
            validated_key,
            user.user_id,
            exc,
        )
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Uploaded raw photo was not found in storage. Please upload the photo again.",
        ) from exc

    try:
        norm_result = await _run_storage(
            _normalize_photo_pipeline,
            storage,
            normalizer,
            raw_bytes,
        )
    except ValueError as exc:
        logger.warning(
            "Invalid image payload during photo processing for user %s: %s",
            user.user_id,
            exc,
        )
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Uploaded file could not be decoded as a valid image.",
        ) from exc
    except Exception as exc:
        logger.exception("Vision normalization failed for user %s: %s", user.user_id, exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Pose alignment failed while processing the photo.",
        ) from exc

    aligned_key = f"users/{user.user_id}/aligned/{uuid.uuid4()}.webp"
    try:
        await _run_storage(
            storage.upload_bytes,
            aligned_key,
            norm_result.aligned_image_bytes,
            content_type="image/webp",
        )
    except Exception as exc:
        logger.exception(
            "Failed to upload aligned photo %s for user %s: %s",
            aligned_key,
            user.user_id,
            exc,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to store aligned photo in object storage.",
        ) from exc

    session_factory = getattr(request.app.state, "session_factory", None)
    if session_factory is None:
        _invalidate_presigned_read_url(storage, aligned_key)
        await _run_storage(storage.delete_object_best_effort, aligned_key)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Database session factory is not initialized.",
        )

    if profile.baseline_photo_id is not None:
        previous_photo, adherence_summary, queried_base_photo = await asyncio.gather(
            _fetch_latest_photo_read(session_factory, user.user_id),
            _fetch_adherence_read(session_factory, user.user_id),
            _fetch_baseline_photo_read(session_factory, user.user_id, profile.baseline_photo_id),
        )
    else:
        previous_photo, adherence_summary = await asyncio.gather(
            _fetch_latest_photo_read(session_factory, user.user_id),
            _fetch_adherence_read(session_factory, user.user_id),
        )
        queried_base_photo = None

    previous_webp: bytes | None = None
    baseline_webp: bytes | None = None
    days_since_previous: int | None = None
    prev_key: str | None = None
    base_key: str | None = None

    if previous_photo is not None:
        now_utc = datetime.now(UTC)
        prev_created = previous_photo.created_at
        if prev_created.tzinfo is None:
            prev_created = prev_created.replace(tzinfo=UTC)
        days_since_previous = max(0, (now_utc - prev_created).days)
        prev_key = previous_photo.aligned_storage_key or previous_photo.raw_storage_key

    if profile.baseline_photo_id:
        base_photo = (
            previous_photo
            if (previous_photo is not None and previous_photo.id == profile.baseline_photo_id)
            else queried_base_photo
        )
        if (
            base_photo
            and (previous_photo is None or base_photo.id != previous_photo.id)
            and base_photo.aligned_storage_key
        ):
            base_key = base_photo.aligned_storage_key

    download_keys: list[tuple[str, str]] = []
    if prev_key:
        download_keys.append(("previous", prev_key))
    if base_key and base_key != prev_key:
        download_keys.append(("baseline", base_key))

    if download_keys:
        gathered = await asyncio.gather(*(_run_storage(storage.download_bytes, key) for _, key in download_keys))
        for (label, _), payload in zip(download_keys, gathered, strict=True):
            if label == "previous":
                previous_webp = payload
            elif label == "baseline":
                baseline_webp = payload

    swr = norm_result.shoulder_to_waist_ratio if norm_result.shoulder_to_waist_ratio is not None else "N/A"
    whr = norm_result.waist_to_hip_ratio if norm_result.waist_to_hip_ratio is not None else "N/A"
    weight_label = f"{body.weight_kg} kg" if body.weight_kg is not None else "unlogged"
    goal_with_metrics = (
        f"{profile.goal_summary} "
        f"(Role: {body.role.value}; "
        f"Weight: {weight_label}; "
        f"Shoulder:Waist: {swr}; "
        f"Waist:Hip: {whr}; "
        f"Notes: {body.user_notes or 'None'})"
    )

    ai_timeout_s = max(5.0, float(getattr(coach.settings, "ai_timeout_seconds", 24.0)))
    try:
        assessment: PhysiqueAssessment = await asyncio.wait_for(
            coach.evaluate_checkin(
                current_webp=norm_result.aligned_image_bytes,
                previous_webp=previous_webp,
                baseline_webp=baseline_webp,
                goal_summary=goal_with_metrics,
                preferred_style=profile.preferred_style,
                adherence_summary=adherence_summary,
                days_since_previous=days_since_previous,
            ),
            timeout=ai_timeout_s,
        )
        assessment_dict = assessment.model_dump(mode="json")
        assessment_dict["body_composition_summary"] = assessment.current_shape_summary
        assessment_dict["recommended_training_focus"] = assessment.workout_adjustment.priority_muscle_groups
    except (Exception, asyncio.CancelledError):
        logger.warning(
            "evaluate_checkin failed or timed out; using fallback assessment",
            exc_info=True,
        )
        assessment_dict = coach.build_fallback_assessment(
            role_label=body.role.value,
            goal_summary=profile.goal_summary,
            preferred_style=profile.preferred_style,
            days_since_previous=days_since_previous,
        )

    try:
        photo = PhysiquePhoto(
            user_id=user.user_id,
            role=body.role,
            raw_storage_key=validated_key,
            aligned_storage_key=aligned_key,
            weight_kg=body.weight_kg,
            user_notes=body.user_notes,
            shoulder_to_waist_ratio=norm_result.shoulder_to_waist_ratio,
            waist_to_hip_ratio=norm_result.waist_to_hip_ratio,
            pose_landmarks=norm_result.landmarks_summary,
            ai_analysis=assessment_dict,
        )
        db.add(photo)
        await db.flush()

        if body.role == PhotoRole.BASELINE:
            profile.baseline_photo_id = photo.id
        elif body.role == PhotoRole.GOAL:
            profile.goal_photo_id = photo.id

        await db.commit()
        await db.refresh(photo)
    except Exception:
        _invalidate_presigned_read_url(storage, aligned_key)
        await _run_storage(storage.delete_object_best_effort, aligned_key)
        raise

    await _invalidate_workout_ctx(_get_valkey_client(request), user.user_id)

    aligned_preview_url = await _get_presigned_read_url_cached(storage, aligned_key)
    return PhotoAnalysisResponse(
        photo_id=photo.id,
        role=photo.role,
        aligned_preview_url=aligned_preview_url,
        pose_detected=norm_result.pose_detected,
        shoulder_to_waist_ratio=photo.shoulder_to_waist_ratio,
        waist_to_hip_ratio=photo.waist_to_hip_ratio,
        ai_analysis=photo.ai_analysis,
    )


@router.get("/photos", response_model=PhotoHistoryResponse)
async def list_photo_history(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    storage: Annotated[ObjectStorageService, Depends(get_storage)],
    coach: Annotated[AICoachService, Depends(get_ai_coach)],
    order: Literal["asc", "desc"] = "asc",
    limit: int = 50,
) -> PhotoHistoryResponse:
    clamped_limit = max(1, min(limit, 200))
    stmt = select(PhysiquePhoto).where(PhysiquePhoto.user_id == user.user_id).order_by(PhysiquePhoto.created_at.asc())
    rows = (await db.execute(stmt)).scalars().all()

    row_meta: list[tuple[PhysiquePhoto, int | None, str, dict[str, Any]]] = []
    prev_created_at: datetime | None = None

    for row in rows:
        days_delta = max(0, (row.created_at - prev_created_at).days) if prev_created_at is not None else None
        prev_created_at = row.created_at
        key_for_preview = row.aligned_storage_key or row.raw_storage_key
        assessment_payload = coach.normalize_assessment_payload(
            row.ai_analysis,
            role_label=row.role.value,
            days_delta=days_delta,
        )
        row_meta.append((row, days_delta, key_for_preview, assessment_payload))

    if order == "desc":
        row_meta.reverse()

    sliced_meta = row_meta[:clamped_limit]
    preview_urls = await asyncio.gather(
        *(_get_presigned_read_url_cached(storage, key_for_preview) for _, _, key_for_preview, _ in sliced_meta)
    )

    entries: list[PhotoHistoryEntryResponse] = [
        PhotoHistoryEntryResponse(
            id=row.id,
            user_id=row.user_id,
            pose_label=row.role.value,
            notes=row.user_notes,
            preview_url=preview_url,
            days_since_previous=days_delta,
            created_at=row.created_at,
            assessment=assessment_payload,
        )
        for (row, days_delta, _, assessment_payload), preview_url in zip(sliced_meta, preview_urls, strict=True)
    ]

    return PhotoHistoryResponse(total=len(entries), checkins=entries)


@router.delete("/photos/{photo_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_photo(
    photo_id: uuid.UUID,
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    storage: Annotated[ObjectStorageService, Depends(get_storage)],
) -> None:
    photo = await db.get(PhysiquePhoto, photo_id)
    if photo is None or photo.user_id != user.user_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Photo not found.",
        )

    profile = await db.get(UserProfile, user.user_id)
    if profile is not None:
        if profile.baseline_photo_id == photo.id:
            profile.baseline_photo_id = None
        if profile.goal_photo_id == photo.id:
            profile.goal_photo_id = None

    for key in (photo.aligned_storage_key, photo.raw_storage_key):
        if key:
            _invalidate_presigned_read_url(storage, key)
            await _run_storage(storage.delete_object_best_effort, key)

    await db.delete(photo)
    await db.commit()
    await _invalidate_workout_ctx(_get_valkey_client(request), user.user_id)


@router.post(
    "/workouts/today",
    response_model=DailyWorkoutResponse,
    dependencies=[Depends(enforce_ai_rate_limit)],
)
async def generate_todays_workout(
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    coach: Annotated[AICoachService, Depends(get_ai_coach)],
    regenerate: bool = False,
    new_session: bool = False,
) -> DailyWorkoutResponse:
    return await generate_workout_plan(
        body=GenerateWorkoutRequest(
            regenerate=regenerate,
            new_session=new_session,
            session_request=None,
        ),
        request=request,
        user=user,
        db=db,
        coach=coach,
    )


@router.post(
    "/workouts/generate",
    response_model=DailyWorkoutResponse,
    dependencies=[Depends(enforce_ai_rate_limit)],
)
async def generate_workout_plan(
    body: GenerateWorkoutRequest,
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    coach: Annotated[AICoachService, Depends(get_ai_coach)],
) -> DailyWorkoutResponse:
    today = date.today()
    existing_plans = await _get_day_plans(db, user.user_id, today)

    if existing_plans and not body.regenerate and not body.new_session and not body.session_request:
        return _serialize_workout_plan(existing_plans[-1])

    valkey_client = _get_valkey_client(request)
    cache_key = _workout_ctx_cache_key(user.user_id, today)
    lock_key = _workout_ctx_lock_key(cache_key)
    lock_token = str(uuid.uuid4())
    lock_acquired = False

    cached_ctx = await _read_cached_workout_ctx(valkey_client, cache_key)
    if cached_ctx is None and valkey_client is not None:
        lock_acquired = await _acquire_ctx_lock(valkey_client, lock_key, lock_token)
        if not lock_acquired:
            await asyncio.sleep(0.05)
            cached_ctx = await _read_cached_workout_ctx(valkey_client, cache_key)

    try:
        if cached_ctx is not None:
            goal_summary = str(cached_ctx["goal_summary"])
            preferred_style = str(cached_ctx["preferred_style"])
            days_per_week = int(cached_ctx["days_per_week"])
            available_equipment = list(cached_ctx.get("available_equipment") or [])
            injuries_or_constraints = cached_ctx.get("injuries_or_constraints")
            saved_workouts = list(cached_ctx.get("saved_workouts") or [])
            adherence_summary = str(cached_ctx["adherence_summary"])
            latest_assessment = cached_ctx.get("latest_assessment")
        else:
            session_factory = getattr(request.app.state, "session_factory", None)
            if session_factory is None:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Database session factory is not initialized.",
                )

            profile, latest_photo, adherence_summary = await asyncio.gather(
                _get_or_create_profile(db, user.user_id, flush_only=True),
                _fetch_latest_analyzed_photo_read(session_factory, user.user_id),
                _fetch_adherence_read(session_factory, user.user_id),
            )

            latest_assessment = (
                coach.normalize_assessment_payload(
                    latest_photo.ai_analysis,
                    role_label=latest_photo.role.value,
                    days_delta=None,
                )
                if latest_photo is not None
                else None
            )

            goal_summary = profile.goal_summary
            preferred_style = profile.preferred_style
            days_per_week = profile.days_per_week
            available_equipment = list(profile.available_equipment or [])
            injuries_or_constraints = profile.injuries_or_constraints
            saved_workouts = list(profile.saved_workouts or [])

            await _write_cached_workout_ctx(
                valkey_client,
                cache_key,
                {
                    "goal_summary": goal_summary,
                    "preferred_style": preferred_style,
                    "days_per_week": days_per_week,
                    "available_equipment": available_equipment,
                    "injuries_or_constraints": injuries_or_constraints,
                    "saved_workouts": saved_workouts,
                    "adherence_summary": adherence_summary,
                    "latest_assessment": latest_assessment,
                },
            )
    finally:
        if lock_acquired:
            await _release_ctx_lock(valkey_client, lock_key, lock_token)

    coaching_context = coach.build_workout_coaching_context(
        plan_date=today,
        goal_summary=goal_summary,
        preferred_style=preferred_style,
        days_per_week=days_per_week,
        available_equipment=available_equipment,
        injuries_or_constraints=injuries_or_constraints,
        adherence_summary=adherence_summary,
        latest_assessment=latest_assessment,
        session_request=body.session_request,
        regenerate=body.regenerate,
        saved_workouts=saved_workouts,
    )

    ai_timeout_s = max(5.0, float(getattr(coach.settings, "ai_timeout_seconds", 24.0)))
    try:
        plan_output: WorkoutPlanOutput = await asyncio.wait_for(
            coach.generate_daily_workout(coaching_context=coaching_context),
            timeout=ai_timeout_s,
        )
    except (Exception, asyncio.CancelledError):
        logger.warning(
            "generate_daily_workout failed or timed out; using fallback workout",
            exc_info=True,
        )
        plan_output = coach.build_fallback_workout(
            plan_date=today,
            goal_summary=goal_summary,
            preferred_style=preferred_style,
            available_equipment=available_equipment,
            session_request=body.session_request,
            saved_workouts=saved_workouts,
        )

    serialized_tasks = [{**task.model_dump(), "completed": False} for task in plan_output.tasks]

    if existing_plans and not body.new_session:
        target_plan = existing_plans[-1]
        target_plan.focus_area = plan_output.focus_area
        target_plan.rationale = plan_output.rationale
        target_plan.tasks = serialized_tasks
        target_plan.completed = False
        flag_modified(target_plan, "tasks")
        await db.commit()
        await db.refresh(target_plan)
        plan = target_plan
    else:
        next_num = await _next_session_number(db, user.user_id, today)
        plan = DailyWorkoutPlan(
            user_id=user.user_id,
            plan_date=today,
            session_number=next_num,
            focus_area=plan_output.focus_area,
            rationale=plan_output.rationale,
            tasks=serialized_tasks,
            completed=False,
        )
        db.add(plan)
        await db.commit()
        await db.refresh(plan)

    await _invalidate_workout_ctx(valkey_client, user.user_id, today)
    return _serialize_workout_plan(plan)


@router.patch(
    "/workouts/{plan_id}/tasks/{task_index}",
    response_model=DailyWorkoutResponse,
)
async def toggle_workout_task(
    plan_id: uuid.UUID,
    task_index: int,
    body: TaskCompletionRequest,
    request: Request,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> DailyWorkoutResponse:
    plan = await db.get(DailyWorkoutPlan, plan_id)
    if plan is None or plan.user_id != user.user_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Workout plan not found.",
        )

    tasks = list(plan.tasks or [])
    if task_index < 0 or task_index >= len(tasks):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid task index.",
        )

    tasks[task_index] = {**tasks[task_index], "completed": body.completed}
    plan.tasks = tasks
    plan.completed = len(tasks) > 0 and all(bool(t.get("completed")) for t in tasks)
    flag_modified(plan, "tasks")

    await db.commit()
    await db.refresh(plan)
    await _invalidate_workout_ctx(_get_valkey_client(request), user.user_id, plan.plan_date)

    return _serialize_workout_plan(plan)
