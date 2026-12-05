from __future__ import annotations

from collections.abc import Callable
from typing import Any

from sqlalchemy import JSON, Integer, String, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from server.xingjing_storyboard.canvas import CanvasGraph
from server.xingjing_storyboard.errors import VersionConflict
from server.xingjing_storyboard.ports import StoryboardScope


class CanvasBase(DeclarativeBase):
    pass


class CanvasRow(CanvasBase):
    __tablename__ = "xingjing_creation_canvases"
    tenant_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    board_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    shot_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    graph: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)


class CanvasRepository:
    def __init__(self, sessions: Callable[[], Session]) -> None:
        self.sessions = sessions

    def read(self, scope: StoryboardScope, board: str, shot: str) -> dict[str, object]:
        with self.sessions() as session:
            row = session.get(CanvasRow, (scope.tenant_id, scope.workspace_id, scope.project_id, board, shot))
            return {"revision": row.revision, "graph": row.graph} if row else {"revision": 0, "graph": None}

    def write(
        self, scope: StoryboardScope, board: str, shot: str, expected: int, graph: CanvasGraph
    ) -> dict[str, object]:
        key = dict(
            tenant_id=scope.tenant_id,
            workspace_id=scope.workspace_id,
            project_id=scope.project_id,
            board_id=board,
            shot_id=shot,
        )
        payload = graph.model_dump(mode="json", exclude_none=True)
        with self.sessions() as session:
            if not expected:
                session.add(CanvasRow(**key, revision=1, graph=payload))
                try:
                    session.commit()
                    return {"revision": 1, "graph": payload}
                except IntegrityError:
                    session.rollback()
            else:
                written = session.execute(
                    update(CanvasRow)
                    .filter_by(**key, revision=expected)
                    .values(revision=expected + 1, graph=payload)
                    .returning(CanvasRow.revision)
                ).scalar_one_or_none()
                if written is not None:
                    session.commit()
                    return {"revision": written, "graph": payload}
        current = self.read(scope, board, shot)
        if current["revision"] == expected + 1 and current["graph"] == payload:
            return current
        raise VersionConflict("CANVAS_VERSION_CONFLICT", details={"actual": current["revision"]})
