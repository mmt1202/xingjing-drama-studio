"""Persist MiniMax video submission and recovery identities."""

from alembic import op
from server.xingjing_generation_runtime.minimax_jobs import MiniMaxJobBase

revision = "3ed7648fa225"
down_revision = "2cb6537ef114"
branch_labels = None
depends_on = None


def upgrade() -> None:
    MiniMaxJobBase.metadata.create_all(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("Provider submission and settlement evidence must be retained")
