"""create initial tables

Revision ID: 80c71831e718
Revises:
Create Date: 2026-12-04 18:38:25.191646

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "80c71831e718"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "user_profiles",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("goal_summary", sa.Text(), nullable=False),
        sa.Column("preferred_style", sa.String(length=100), nullable=False),
        sa.Column(
            "available_equipment",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
        ),
        sa.Column("injuries_or_constraints", sa.Text(), nullable=True),
        sa.Column("days_per_week", sa.Integer(), nullable=False),
        sa.Column("saved_workouts", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("baseline_photo_id", sa.UUID(), nullable=True),
        sa.Column("goal_photo_id", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("user_id"),
    )

    op.create_table(
        "physique_photos",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column(
            "role",
            sa.Enum("BASELINE", "GOAL", "PROGRESS", name="photo_role_enum"),
            nullable=False,
        ),
        sa.Column("raw_storage_key", sa.String(length=512), nullable=False),
        sa.Column("aligned_storage_key", sa.String(length=512), nullable=True),
        sa.Column("weight_kg", sa.Float(), nullable=True),
        sa.Column("user_notes", sa.Text(), nullable=True),
        sa.Column("shoulder_to_waist_ratio", sa.Float(), nullable=True),
        sa.Column("waist_to_hip_ratio", sa.Float(), nullable=True),
        sa.Column("pose_landmarks", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("ai_analysis", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["user_profiles.user_id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_physique_photos_user_created",
        "physique_photos",
        ["user_id", "created_at"],
        unique=False,
    )

    op.create_foreign_key(
        "fk_user_profiles_baseline_photo_id",
        "user_profiles",
        "physique_photos",
        ["baseline_photo_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_foreign_key(
        "fk_user_profiles_goal_photo_id",
        "user_profiles",
        "physique_photos",
        ["goal_photo_id"],
        ["id"],
        ondelete="SET NULL",
    )

    op.create_table(
        "daily_workout_plans",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("plan_date", sa.Date(), nullable=False),
        sa.Column("session_number", sa.Integer(), nullable=False),
        sa.Column("focus_area", sa.String(length=120), nullable=False),
        sa.Column("rationale", sa.Text(), nullable=False),
        sa.Column("tasks", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("completed", sa.Boolean(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["user_profiles.user_id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_daily_workout_user_date",
        "daily_workout_plans",
        ["user_id", "plan_date"],
        unique=False,
    )
    op.create_index(
        "ix_daily_workout_user_date_session",
        "daily_workout_plans",
        ["user_id", "plan_date", "session_number"],
        unique=False,
    )

    op.create_table(
        "photo_checkins",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("storage_key", sa.String(length=512), nullable=False),
        sa.Column("pose_label", sa.String(length=64), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column(
            "assessment_payload",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user_profiles.user_id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_photo_checkins_user_created",
        "photo_checkins",
        ["user_id", "created_at"],
        unique=False,
    )
    op.create_index(op.f("ix_photo_checkins_user_id"), "photo_checkins", ["user_id"], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(op.f("ix_photo_checkins_user_id"), table_name="photo_checkins")
    op.drop_index("ix_photo_checkins_user_created", table_name="photo_checkins")
    op.drop_table("photo_checkins")

    op.drop_index("ix_daily_workout_user_date_session", table_name="daily_workout_plans")
    op.drop_index("ix_daily_workout_user_date", table_name="daily_workout_plans")
    op.drop_table("daily_workout_plans")

    op.drop_constraint("fk_user_profiles_goal_photo_id", "user_profiles", type_="foreignkey")
    op.drop_constraint("fk_user_profiles_baseline_photo_id", "user_profiles", type_="foreignkey")

    op.drop_index("ix_physique_photos_user_created", table_name="physique_photos")
    op.drop_table("physique_photos")

    op.drop_table("user_profiles")

    sa.Enum(name="photo_role_enum").drop(op.get_bind(), checkfirst=True)
