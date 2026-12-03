import uuid
from datetime import date, datetime
from enum import StrEnum
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy import (
    Date,
    DateTime,
    Enum,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.ext.asyncio import AsyncAttrs, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

from app.core.config import get_settings


class Base(AsyncAttrs, DeclarativeBase):
    pass


class PhotoRole(StrEnum):
    BASELINE = "baseline"
    GOAL = "goal"
    PROGRESS = "progress"


class UserProfile(Base):
    __tablename__ = "user_profiles"

    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    goal_summary: Mapped[str] = mapped_column(
        Text, default="Build lean muscle and reduce body fat"
    )
    preferred_style: Mapped[str] = mapped_column(String(100), default="hypertrophy")
    available_equipment: Mapped[list[str]] = mapped_column(JSONB, default=list)
    injuries_or_constraints: Mapped[str | None] = mapped_column(Text, nullable=True)
    days_per_week: Mapped[int] = mapped_column(default=4)
    saved_workouts: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, default=list)

    baseline_photo_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("physique_photos.id", ondelete="SET NULL", use_alter=True),
        nullable=True,
    )
    goal_photo_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("physique_photos.id", ondelete="SET NULL", use_alter=True),
        nullable=True,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    photos: Mapped[list["PhysiquePhoto"]] = relationship(
        back_populates="user",
        foreign_keys="PhysiquePhoto.user_id",
        cascade="all, delete-orphan",
    )
    workout_plans: Mapped[list["DailyWorkoutPlan"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )


class PhysiquePhoto(Base):
    __tablename__ = "physique_photos"
    __table_args__ = (
        Index("ix_physique_photos_user_created", "user_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("user_profiles.user_id", ondelete="CASCADE"),
        nullable=False,
    )
    role: Mapped[PhotoRole] = mapped_column(
        Enum(PhotoRole, name="photo_role_enum"), nullable=False
    )

    # Private S3/R2 object keys (raw and MediaPipe pose-aligned normalized image)
    raw_storage_key: Mapped[str] = mapped_column(String(512), nullable=False)
    aligned_storage_key: Mapped[str | None] = mapped_column(String(512), nullable=True)

    # Optional user metrics logged alongside photo
    weight_kg: Mapped[float | None] = mapped_column(Float, nullable=True)
    user_notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Deterministic Computer Vision metrics (MediaPipe)
    shoulder_to_waist_ratio: Mapped[float | None] = mapped_column(Float, nullable=True)
    waist_to_hip_ratio: Mapped[float | None] = mapped_column(Float, nullable=True)
    pose_landmarks: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)

    # Structured PydanticAI VLM comparison output
    ai_analysis: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    user: Mapped["UserProfile"] = relationship(
        back_populates="photos",
        foreign_keys=[user_id],
    )


class DailyWorkoutPlan(Base):
    __tablename__ = "daily_workout_plans"
    __table_args__ = (
        Index("ix_daily_workout_user_date", "user_id", "plan_date"),
        Index(
            "ix_daily_workout_user_date_session",
            "user_id",
            "plan_date",
            "session_number",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("user_profiles.user_id", ondelete="CASCADE"),
        nullable=False,
    )
    plan_date: Mapped[date] = mapped_column(Date, nullable=False)
    session_number: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    focus_area: Mapped[str] = mapped_column(String(120), nullable=False)
    rationale: Mapped[str] = mapped_column(Text, nullable=False)

    # Structured list of workout tasks generated by PydanticAI
    tasks: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    completed: Mapped[bool] = mapped_column(default=False)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    user: Mapped["UserProfile"] = relationship(back_populates="workout_plans")


def _prepare_asyncpg_url_and_args(raw_url: str) -> tuple[str, dict[str, Any]]:
    normalized = raw_url.strip()
    if normalized.startswith("postgres://"):
        normalized = "postgresql+asyncpg://" + normalized[len("postgres://") :]
    elif normalized.startswith("postgresql://"):
        normalized = "postgresql+asyncpg://" + normalized[len("postgresql://") :]

    parts = urlsplit(normalized)
    host = (parts.hostname or "").lower()
    is_local = host in {"localhost", "127.0.0.1", "::1"}
    is_pooler = "pooler.supabase.com" in host or parts.port == 6543

    filtered_query = [
        (k, v)
        for k, v in parse_qsl(parts.query, keep_blank_values=True)
        if k.lower() not in {"sslmode", "ssl"}
    ]
    clean_url = urlunsplit(
        (
            parts.scheme,
            parts.netloc,
            parts.path,
            urlencode(filtered_query),
            parts.fragment,
        )
    )

    connect_args: dict[str, Any] = {}
    if not is_local:
        connect_args["ssl"] = "require"
    if is_pooler:
        # Required when connecting through transaction-mode connection poolers
        connect_args["statement_cache_size"] = 0

    return clean_url, connect_args


def create_engine_and_sessionmaker() -> tuple[Any, async_sessionmaker[Any]]:
    settings = get_settings()
    db_url, connect_args = _prepare_asyncpg_url_and_args(
        settings.database_url.get_secret_value()
    )
    engine = create_async_engine(
        db_url,
        pool_pre_ping=True,
        pool_size=5,
        max_overflow=5,
        connect_args=connect_args,
    )
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    return engine, session_factory
