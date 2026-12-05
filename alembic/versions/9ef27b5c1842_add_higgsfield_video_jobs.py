"""Persist Higgsfield request identities and exact idempotent submissions."""

from alembic import op
from server.xingjing_generation_runtime.higgsfield_jobs import HiggsfieldJobBase

revision = "9ef27b5c1842"
down_revision = "8d3b71e25a49"
branch_labels = None
depends_on = None


def upgrade() -> None:
    HiggsfieldJobBase.metadata.create_all(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("Provider submission and settlement evidence must be retained")
