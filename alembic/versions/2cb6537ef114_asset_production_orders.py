"""Queue selected asset production steps and retain their progress."""

import sqlalchemy as sa

from alembic import op

revision = "2cb6537ef114"
down_revision = "8bd26f6cd423"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "xingjing_asset_production",
        sa.Column("tenant_id", sa.String(128), primary_key=True),
        sa.Column("workspace_id", sa.String(128), primary_key=True),
        sa.Column("project_id", sa.String(128), primary_key=True),
        sa.Column("run_id", sa.String(36), primary_key=True),
        sa.Column("asset_id", sa.String(128), primary_key=True),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("step", sa.String(24), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("lease", sa.String(36)),
    )
    op.create_index("ix_xj_asset_production_due", "xingjing_asset_production", ["state", "due_at"])
    op.create_index(
        "ix_xj_asset_production_library",
        "xingjing_asset_production",
        ["workspace_id", "project_id", "asset_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_table("xingjing_asset_production")
