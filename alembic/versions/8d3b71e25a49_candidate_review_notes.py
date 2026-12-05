"""Store timed notes for immutable shot video candidates."""

from alembic import op
from server.xingjing_storyboard_persistence.candidate_review import ReviewBase

revision = "8d3b71e25a49"
down_revision = "5f71bd20e94a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    ReviewBase.metadata.create_all(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    ReviewBase.metadata.drop_all(op.get_bind(), checkfirst=True)
