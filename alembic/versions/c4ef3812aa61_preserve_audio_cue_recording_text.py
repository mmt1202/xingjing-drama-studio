"""Persist the approved spoken line for cue recording retries and adoption."""

import sqlalchemy as sa

from alembic import op

revision = "c4ef3812aa61"
down_revision = "8be42d0f971a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("xingjing_audio_generation_tasks", sa.Column("approved_speech_text", sa.String(4000)))


def downgrade() -> None:
    op.drop_column("xingjing_audio_generation_tasks", "approved_speech_text")
