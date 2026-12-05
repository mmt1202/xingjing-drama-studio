from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import JSON, DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from server.xingjing_ai.models import AiBase

from .types import CreativeAction, CreativeIntent, CreativeTopic


class ConversationRow(AiBase):
    __tablename__ = "xingjing_creative_conversations"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer)
    exchanges: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    pending_token: Mapped[str | None] = mapped_column(String(32), nullable=True)
    pending_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ReferenceRow(AiBase):
    __tablename__ = "xingjing_creative_references"

    id: Mapped[str] = mapped_column(String(45), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(64))
    project_id: Mapped[str] = mapped_column(String(64))
    actor_id: Mapped[str] = mapped_column(String(128))
    topic: Mapped[str] = mapped_column(String(16))
    name: Mapped[str] = mapped_column(String(200))
    kind: Mapped[str] = mapped_column(String(8))
    media_type: Mapped[str] = mapped_column(String(40))
    size_bytes: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    object_key: Mapped[str] = mapped_column(String(512))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class CreativeTurnRow(AiBase):
    __tablename__ = "xingjing_creative_turns"
    scope_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    turn_id: Mapped[str] = mapped_column(String(96), primary_key=True)
    fingerprint: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16))
    revision: Mapped[int] = mapped_column(Integer)
    state: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class TurnInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: CreativeTopic
    scopeKey: str = Field(min_length=1, max_length=192)
    clientTurnId: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,96}$")
    expectedRevision: int = Field(ge=0, strict=True)
    message: str = Field(min_length=1, max_length=8000)
    context: dict[str, Any]
    referenceIds: list[str] = Field(default_factory=list, max_length=6)
    aiOptions: dict[str, str] | None = None
    action: Literal["rewriteShotDescription"] | None = None


class ApplyShotInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    replacement: str = Field(min_length=1, max_length=12000)
    scopeKey: str = Field(min_length=1, max_length=192)


class Observation(BaseModel):
    atSeconds: float | None = Field(ge=0, default=None)
    observation: str


class ReferenceAnalysis(BaseModel):
    id: str
    role: str
    observations: list[Observation] = Field(default_factory=list, max_length=8)


class ContinuityProposal(BaseModel):
    subject: str
    attribute: str
    value: str
    effectiveFrom: str | None = None


class CreativeReply(BaseModel):
    approach: str | None = Field(default=None, max_length=800)
    message: str = Field(min_length=1)
    intent: CreativeIntent
    action: CreativeAction
    brief: str
    prompt: str
    originalText: str | None = None
    replacementText: str | None = None
    continuity: ContinuityProposal | None = None
    references: list[ReferenceAnalysis] = Field(default_factory=list, max_length=6)


class CanvasReply(CreativeReply):
    sourceBase: Literal["original", "latest"] | None = None
    outputRatio: Literal["16:9", "9:16", "1:1", "3:2", "2:3", "4:3", "3:4", "21:9"] | None = None


class ProfileFieldEdit(BaseModel):
    field: str = Field(min_length=1, max_length=48)
    value: str = Field(max_length=4000)


class AssetEditorReply(CanvasReply):
    profileChanges: list[ProfileFieldEdit] = Field(default_factory=list, max_length=8)
