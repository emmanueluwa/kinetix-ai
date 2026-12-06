"""drop photo_checkins table

Revision ID: e2d2adef7a36
Revises: 80c71831e718
Create Date: 2026-12-06 10:43:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e2d2adef7a36"
down_revision: str | Sequence[str] | None = "80c71831e718"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.drop_index(op.f("ix_photo_checkins_user_id"), table_name="photo_checkins")
    op.drop_index("ix_photo_checkins_user_created", table_name="photo_checkins")
    op.drop_table("photo_checkins")


def downgrade() -> None:
    """Downgrade schema."""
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
    op.create_index(
        op.f("ix_photo_checkins_user_id"),
        "photo_checkins",
        ["user_id"],
        unique=False,
    )
