"""Store the creator's continuity decisions by project and story position."""

import sqlalchemy as sa

from alembic import op

revision = "8be42d0f971a"
down_revision = "03a91f4c82d7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "xingjing_story_continuity",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("tenant_id", sa.String(128), nullable=False),
        sa.Column("workspace_id", sa.String(128), nullable=False),
        sa.Column("project_id", sa.String(128), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=False),
        sa.Column("board_version", sa.Integer(), nullable=False),
        sa.Column("fact", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_xj_story_continuity_scope",
        "xingjing_story_continuity",
        ["tenant_id", "workspace_id", "project_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_xj_story_continuity_scope", table_name="xingjing_story_continuity")
    op.drop_table("xingjing_story_continuity")
