"""Keep creator model choices and reconnectable public replies."""

import sqlalchemy as sa

from alembic import op

revision = "5f71bd20e94a"
down_revision = "1d6e8c20fa49"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "xingjing_ai_action_choices",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("workspace_id", sa.String(64), nullable=False),
        sa.Column("project_id", sa.String(64), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=False),
        sa.Column("action", sa.String(40), nullable=False),
        sa.Column("target", sa.String(1024), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("options", sa.JSON(), nullable=False),
    )
    op.create_index("ix_xingjing_ai_action_choices_project_id", "xingjing_ai_action_choices", ["project_id"])
    op.create_table(
        "xingjing_creative_turns",
        sa.Column("scope_id", sa.String(64), primary_key=True),
        sa.Column("turn_id", sa.String(96), primary_key=True),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("state", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("xingjing_creative_turns")
    op.drop_table("xingjing_ai_action_choices")
