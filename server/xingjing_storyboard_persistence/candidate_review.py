"""Review notes belong to an immutable candidate, independently of storyboard edits."""

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy import Boolean, Index, Integer, String, Text, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from server.xingjing_storyboard.errors import IdempotencyConflict, StoryboardNotFound
from server.xingjing_storyboard.ports import StoryboardScope

TimeMs = Annotated[int, Field(strict=True, ge=0, le=86_400_000)]


class CandidateNote(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    id: UUID
    atMs: TimeMs
    endMs: TimeMs | None = None
    change: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    preserve: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""

    @model_validator(mode="after")
    def ordered_interval(self) -> Self:
        if self.endMs is not None and self.endMs <= self.atMs:
            raise ValueError("INVALID_CANDIDATE_REVIEW_INTERVAL")
        return self


class ReviewBase(DeclarativeBase):
    pass


class ReviewNoteRow(ReviewBase):
    __tablename__ = "xingjing_candidate_review_notes"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(128))
    workspace_id: Mapped[str] = mapped_column(String(128))
    project_id: Mapped[str] = mapped_column(String(128))
    board_id: Mapped[str] = mapped_column(String(160))
    shot_id: Mapped[str] = mapped_column(String(160))
    candidate_id: Mapped[str] = mapped_column(String(128))
    task_id: Mapped[str] = mapped_column(String(128))
    actor_id: Mapped[str] = mapped_column(String(128))
    board_version: Mapped[int] = mapped_column(Integer)
    at_ms: Mapped[int] = mapped_column(Integer)
    end_ms: Mapped[int | None] = mapped_column(Integer)
    change: Mapped[str] = mapped_column(Text)
    preserve: Mapped[str] = mapped_column(Text)
    resolved: Mapped[bool] = mapped_column(Boolean)
    created: Mapped[str] = mapped_column(String(40))
    __table_args__ = (Index("ix_candidate_notes_scope", "tenant_id", "workspace_id", "project_id", "candidate_id"),)

    def response(self) -> dict[str, object]:
        return {
            "id": self.id,
            "candidateId": self.candidate_id,
            "taskId": self.task_id,
            "atMs": self.at_ms,
            "endMs": self.end_ms,
            "change": self.change,
            "preserve": self.preserve,
            "resolved": self.resolved,
            "boardVersion": self.board_version,
            "createdAt": self.created,
        }


def review_scope(scope: StoryboardScope, board: str, shot: str, candidate: str) -> dict[str, str]:
    return dict(
        tenant_id=scope.tenant_id,
        workspace_id=scope.workspace_id,
        project_id=scope.project_id,
        board_id=board,
        shot_id=shot,
        candidate_id=candidate,
    )


class CandidateReviews:
    def __init__(self, sessions: Callable[[], Session]) -> None:
        self.sessions = sessions

    def list_notes(self, key: dict[str, str]) -> list[dict[str, object]]:
        with self.sessions() as session:
            notes = select(ReviewNoteRow).filter_by(**key).order_by(ReviewNoteRow.at_ms, ReviewNoteRow.created)
            return [row.response() for row in session.scalars(notes)]

    def anchor(self, key: dict[str, str], note_id: str) -> int:
        with self.sessions() as session:
            instant = session.scalar(select(ReviewNoteRow.at_ms).filter_by(**key, id=note_id))
            if instant is None:
                raise StoryboardNotFound("CANDIDATE_REVIEW_NOT_FOUND")
            return instant

    def add(self, key: dict[str, str], actor: str, version: int, task: str, note: CandidateNote) -> dict[str, object]:
        fields = dict(at_ms=note.atMs, end_ms=note.endMs, change=note.change, preserve=note.preserve)
        with self.sessions() as session:
            row = ReviewNoteRow(
                **key,
                **fields,
                id=str(note.id),
                actor_id=actor,
                board_version=version,
                task_id=task,
                created=datetime.now(UTC).isoformat(),
                resolved=False,
            )
            session.add(row)
            try:
                session.commit()
                return row.response()
            except IntegrityError:
                session.rollback()
                previous = session.scalar(
                    select(ReviewNoteRow).filter_by(**key, **fields, id=str(note.id), actor_id=actor)
                )
                if previous:
                    return previous.response()
                raise IdempotencyConflict("IDEMPOTENCY_CONFLICT") from None

    def resolve(self, key: dict[str, str], note_id: str, resolved: bool) -> dict[str, object]:
        with self.sessions() as session:
            row = session.scalar(select(ReviewNoteRow).filter_by(**key, id=note_id))
            if not row:
                raise StoryboardNotFound("CANDIDATE_REVIEW_NOT_FOUND")
            row.resolved = resolved
            session.commit()
            return row.response()
