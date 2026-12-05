"""Durable Higgsfield submissions, pinned credentials and settlement quotes."""

from datetime import datetime

from sqlalchemy import JSON, DateTime, Index, Integer, String
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class HiggsfieldJobBase(DeclarativeBase):
    pass


class HiggsfieldJobRow(HiggsfieldJobBase):
    __tablename__ = "xingjing_higgsfield_video_jobs"
    __table_args__ = (Index("ix_xj_higgsfield_pending", "status", "updated_at"),)

    task_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(128), nullable=False)
    project_id: Mapped[str] = mapped_column(String(128), nullable=False)
    request_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    model_id: Mapped[str] = mapped_column(String(255), nullable=False)
    credential_ref: Mapped[str] = mapped_column(String(128), nullable=False)
    credential_revision: Mapped[str] = mapped_column(String(128), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    provider_job_id: Mapped[str | None] = mapped_column(String(255))
    pricing_version: Mapped[str] = mapped_column(String(64), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    estimated_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    actual_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(128))
    submission: Mapped[dict | None] = mapped_column(JSON)
    status_url: Mapped[str | None] = mapped_column(String(2048))
    cancel_url: Mapped[str | None] = mapped_column(String(2048))
    result: Mapped[dict | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
