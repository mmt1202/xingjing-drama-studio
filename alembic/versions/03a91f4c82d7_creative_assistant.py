"""Persist scoped creative conversations and reference media."""

import sqlalchemy as sa

from alembic import op

revision = "03a91f4c82d7"
down_revision = "4af8759fb336"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "xingjing_creative_conversations",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("exchanges", sa.JSON(), nullable=False),
        sa.Column("pending_token", sa.String(32), nullable=True),
        sa.Column("pending_until", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_table(
        "xingjing_creative_references",
        sa.Column("id", sa.String(45), primary_key=True),
        sa.Column("workspace_id", sa.String(64), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=False),
        sa.Column("topic", sa.String(16), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("media_type", sa.String(40), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("object_key", sa.String(512), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("xingjing_creative_references")
    op.drop_table("xingjing_creative_conversations")
