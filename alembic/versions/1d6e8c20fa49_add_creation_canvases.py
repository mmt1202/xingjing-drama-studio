"""Persist the shared free canvas and per-shot creation canvases."""

import sqlalchemy as sa

from alembic import op

revision = "1d6e8c20fa49"
down_revision = "c4ef3812aa61"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "xingjing_creation_canvases",
        sa.Column("tenant_id", sa.String(128), primary_key=True),
        sa.Column("workspace_id", sa.String(128), primary_key=True),
        sa.Column("project_id", sa.String(128), primary_key=True),
        sa.Column("board_id", sa.String(160), primary_key=True),
        sa.Column("shot_id", sa.String(160), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("graph", sa.JSON(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("xingjing_creation_canvases")
