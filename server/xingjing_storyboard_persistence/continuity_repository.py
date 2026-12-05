from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from typing import cast

from sqlalchemy import JSON, DateTime, Index, Integer, String, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from server.xingjing_storyboard.continuity import ContinuityFact
from server.xingjing_storyboard.errors import IdempotencyConflict, VersionConflict
from server.xingjing_storyboard.ports import StoryboardScope

from .repository import StoryboardRow


class ContinuityBase(DeclarativeBase):
    pass


class ContinuityDecisionRow(ContinuityBase):
    __tablename__ = "xingjing_story_continuity"
    __table_args__ = (Index("ix_xj_story_continuity_scope", "tenant_id", "workspace_id", "project_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(128), nullable=False)
    workspace_id: Mapped[str] = mapped_column(String(128), nullable=False)
    project_id: Mapped[str] = mapped_column(String(128), nullable=False)
    actor_id: Mapped[str] = mapped_column(String(128), nullable=False)
    board_version: Mapped[int] = mapped_column(Integer, nullable=False)
    fact: Mapped[dict[str, object]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


@dataclass(frozen=True, slots=True)
class SavedContinuity:
    fact: ContinuityFact
    board_version: int


def continuity_decision_id(scope: StoryboardScope, actor_id: str, request_key: str) -> str:
    return sha256(
        json.dumps([scope.tenant_id, scope.workspace_id, scope.project_id, actor_id, request_key]).encode()
    ).hexdigest()


class SqlAlchemyContinuityRepository:
    def __init__(self, sessions: Callable[[], Session]) -> None:
        self._sessions = sessions

    def list(self, scope: StoryboardScope) -> tuple[SavedContinuity, ...]:
        with self._sessions() as session:
            rows = session.scalars(
                select(ContinuityDecisionRow)
                .where(
                    ContinuityDecisionRow.tenant_id == scope.tenant_id,
                    ContinuityDecisionRow.workspace_id == scope.workspace_id,
                    ContinuityDecisionRow.project_id == scope.project_id,
                )
                .order_by(ContinuityDecisionRow.created_at, ContinuityDecisionRow.id)
            )
            return tuple(SavedContinuity(cast(ContinuityFact, row.fact), row.board_version) for row in rows)

    def save(self, scope: StoryboardScope, actor_id: str, item: SavedContinuity) -> SavedContinuity:
        fact = item.fact
        with self._sessions() as session:
            replay = session.get(ContinuityDecisionRow, fact["id"])
            if replay is not None:
                return self._replay(replay, item)
            actual = session.scalar(
                select(StoryboardRow.version)
                .where(
                    StoryboardRow.tenant_id == scope.tenant_id,
                    StoryboardRow.workspace_id == scope.workspace_id,
                    StoryboardRow.project_id == scope.project_id,
                    StoryboardRow.storyboard_id == fact["storyboardId"],
                )
                .with_for_update()
            )
            if actual != item.board_version:
                # Another caller might have completed this same operation while the row was locked.
                replay = session.get(ContinuityDecisionRow, fact["id"])
                if replay is not None:
                    return self._replay(replay, item)
                raise VersionConflict(
                    "STORYBOARD_VERSION_CONFLICT", details={"expected": item.board_version, "actual": actual}
                )
            session.add(
                ContinuityDecisionRow(
                    id=fact["id"],
                    tenant_id=scope.tenant_id,
                    workspace_id=scope.workspace_id,
                    project_id=scope.project_id,
                    actor_id=actor_id,
                    board_version=item.board_version,
                    fact=dict(fact),
                    created_at=datetime.now(UTC),
                )
            )
            try:
                session.commit()
            except IntegrityError:
                session.rollback()
                replay = session.get(ContinuityDecisionRow, fact["id"])
                if replay is None:
                    raise
                return self._replay(replay, item)
        return item

    @staticmethod
    def _replay(row: ContinuityDecisionRow, item: SavedContinuity) -> SavedContinuity:
        if row.board_version != item.board_version or row.fact != dict(item.fact):
            raise IdempotencyConflict("IDEMPOTENCY_KEY_REUSED")
        return item
