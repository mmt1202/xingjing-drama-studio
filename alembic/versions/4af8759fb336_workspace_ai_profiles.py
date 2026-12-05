"""Workspace AI configuration revisions and execution snapshots."""

from alembic import op
from server.xingjing_ai.models import AiBase

revision = "4af8759fb336"
down_revision = "3ed7648fa225"
branch_labels = None
depends_on = None


def upgrade() -> None:
    AiBase.metadata.create_all(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("AI configuration revisions and execution evidence must be retained")
