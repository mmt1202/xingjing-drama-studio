"""Durable, asset-scoped work orders for the project production library."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from sqlalchemy import JSON, DateTime, Index, String, func, select
from sqlalchemy.orm import Mapped, Session, mapped_column

from server.xingjing_assets.errors import VersionConflict
from server.xingjing_identity_context import TrustedWorkspaceContext
from server.xingjing_platform_persistence.persistence import ProjectRow

from .repository import AssetRow, Base, IdempotencyRow


class ProductionRow(Base):
    __tablename__ = "xingjing_asset_production"
    __table_args__ = (
        Index("ix_xj_asset_production_due", "state", "due_at"),
        Index("ix_xj_asset_production_library", "workspace_id", "project_id", "asset_id", "created_at"),
    )
    tenant_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    run_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    asset_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    fingerprint: Mapped[str] = mapped_column(String(64))
    state: Mapped[str] = mapped_column(String(16))
    step: Mapped[str] = mapped_column(String(24))
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    lease: Mapped[str | None] = mapped_column(String(36))


def project_style(
    factory: Callable[[], Session],
    context: TrustedWorkspaceContext,
    project: str,
    *,
    change: tuple[str, str] | None = None,
    design: dict[str, str] | None = None,
) -> tuple[str, dict[str, str] | None]:
    query = select(ProjectRow).where(
        ProjectRow.id == project,
        ProjectRow.workspace_id == context.workspace_id,
        ProjectRow.tenant_id == context.tenant_id,
        ProjectRow.deleted_at.is_(None),
    )
    with factory() as db, db.begin():
        row = db.scalar(query.with_for_update() if change else query)
        if row is None:
            raise LookupError("PROJECT_NOT_FOUND")
        style = str(row.configuration.get("visualStyle") or "")
        saved = row.configuration.get("assetArtDirection")
        current = saved.get("design") if isinstance(saved, dict) and saved.get("text") == style else None
        if change and (style != change[1] or design != current):
            if style != change[0] and style != change[1]:
                raise VersionConflict("PROJECT_STYLE_CHANGED")
            style = change[1]
            current = design
            updated = {**row.configuration, "visualStyle": style}
            if design:
                updated["assetArtDirection"] = {"text": style, "design": design}
            else:
                updated.pop("assetArtDirection", None)
            row.configuration = updated
            row.version += 1
            row.updated_at = datetime.now(UTC)
        return style, current if isinstance(current, dict) else None


def _scope(context: TrustedWorkspaceContext, project: str):
    return (
        ProductionRow.tenant_id == context.tenant_id,
        ProductionRow.workspace_id == context.workspace_id,
        ProductionRow.project_id == project,
    )


class AssetProductionOrders:
    def __init__(self, factory: Callable[[], Session]):
        self.factory = factory

    def enqueue(
        self,
        context: TrustedWorkspaceContext,
        project: str,
        run_id: str,
        sources: dict[str, str],
        steps: list[str],
        style: str,
        locale: str,
        redraw: bool = False,
        *,
        step_options: dict[str, dict[str, Any]] | None = None,
        step_quotes: dict[str, tuple[str, int, int | None]] | None = None,
    ) -> dict[str, int]:
        now = datetime.now(UTC)
        parameters: list[Any] = [context.actor_id, sorted(sources.items()), steps, style, locale]
        if redraw:
            parameters.append("redraw")
        selected = {
            step: dict(sorted(values.items())) for step, values in sorted((step_options or {}).items()) if values
        }
        if selected:
            parameters.append({"stepAiOptions": selected})
        if step_quotes:
            parameters.append({"stepQuotes": sorted(step_quotes.items())})
        fingerprint = hashlib.sha256(json.dumps(parameters, ensure_ascii=False).encode()).hexdigest()
        with self.factory() as db, db.begin():
            # Serialize a new order with changes to the project direction and with receipt creation.
            project_row = db.scalar(
                select(ProjectRow)
                .where(
                    ProjectRow.id == project,
                    ProjectRow.workspace_id == context.workspace_id,
                    ProjectRow.tenant_id == context.tenant_id,
                    ProjectRow.deleted_at.is_(None),
                )
                .with_for_update()
            )
            if project_row is None:
                raise LookupError("PROJECT_NOT_FOUND")
            # Lock assets in stable order so concurrent operators cannot schedule the same asset twice.
            assets = db.scalars(
                select(AssetRow)
                .where(
                    AssetRow.tenant_id == context.tenant_id,
                    AssetRow.workspace_id == context.workspace_id,
                    AssetRow.owner_project_id == project,
                    AssetRow.asset_id.in_(sources),
                )
                .order_by(AssetRow.asset_id)
                .with_for_update()
            ).all()
            receipt_key = hashlib.sha256(f"{project}:{run_id}".encode()).hexdigest()
            receipt = db.get(
                IdempotencyRow,
                (context.tenant_id, context.workspace_id, "asset.production", receipt_key),
                with_for_update=True,
            )
            if receipt:
                if receipt.fingerprint != fingerprint:
                    raise VersionConflict("IDEMPOTENCY_KEY_REUSED")
                return {k: int(v) for k, v in receipt.result_payload.items() if isinstance(v, int)}
            if style != str(project_row.configuration.get("visualStyle") or ""):
                raise VersionConflict("PROJECT_STYLE_CHANGED")
            active = set(
                db.scalars(
                    select(ProductionRow.asset_id).where(
                        *_scope(context, project), ProductionRow.state == "active", ProductionRow.asset_id.in_(sources)
                    )
                )
            )
            accepted = 0
            for asset in assets:
                if asset.asset_id in active or asset.current_version_id != sources[asset.asset_id]:
                    continue
                applicable = [
                    step
                    for step in steps
                    if step == "profile"
                    or (step == "reference" and asset.kind != "voice")
                    or (step == "turnaround" and asset.kind == "character")
                ]
                if not applicable:
                    continue
                data = {
                    "actor": context.actor_id,
                    "role": context.role,
                    "permissions": sorted(context.permissions),
                    "steps": applicable,
                    "style": style,
                    "redraw": redraw,
                    "locale": locale,
                    "source": asset.current_version_id,
                    **({"stepAiOptions": selected} if selected else {}),
                    **({"stepQuotes": step_quotes} if step_quotes else {}),
                }
                db.add(
                    ProductionRow(
                        tenant_id=context.tenant_id,
                        workspace_id=context.workspace_id,
                        project_id=project,
                        run_id=run_id,
                        asset_id=asset.asset_id,
                        data=data,
                        fingerprint=fingerprint,
                        state="active",
                        step=applicable[0],
                        due_at=now,
                        created_at=now,
                    )
                )
                accepted += 1
            result = {"accepted": accepted, "skipped": len(sources) - accepted}
            db.add(
                IdempotencyRow(
                    tenant_id=context.tenant_id,
                    workspace_id=context.workspace_id,
                    operation_kind="asset.production",
                    idempotency_key=receipt_key,
                    fingerprint=fingerprint,
                    asset_id=project,
                    result_payload=dict(result),
                    created_at=now,
                )
            )
            return result

    def latest(self, context: TrustedWorkspaceContext, project: str, ids: Sequence[str]) -> dict[str, dict]:
        rank = func.row_number().over(partition_by=ProductionRow.asset_id, order_by=ProductionRow.created_at.desc())
        query = (
            select(
                ProductionRow.asset_id,
                ProductionRow.state,
                ProductionRow.step,
                ProductionRow.due_at,
                ProductionRow.data["reason"].as_string().label("reason"),
                rank.label("rank"),
            )
            .where(*_scope(context, project), ProductionRow.asset_id.in_(ids))
            .subquery()
        )
        with self.factory() as db:
            return {
                row.asset_id: {
                    "state": row.state,
                    "step": row.step,
                    "reason": row.reason,
                    # A terminal checkpoint sets due_at to the time the step ended.
                    **(
                        {"failedAt": row.due_at.replace(tzinfo=row.due_at.tzinfo or UTC).isoformat()}
                        if row.state == "failed"
                        else {}
                    ),
                }
                for row in db.execute(select(query).where(query.c.rank == 1))
            }

    def claim(self) -> ProductionRow | None:
        now = datetime.now(UTC)
        with self.factory() as db, db.begin():
            row = db.scalar(
                select(ProductionRow)
                .where(ProductionRow.state == "active", ProductionRow.due_at <= now)
                .order_by(ProductionRow.due_at, ProductionRow.created_at, ProductionRow.asset_id)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            if row:
                row.lease = str(uuid4())
                row.due_at = now + timedelta(minutes=6)
                db.flush()
                db.expunge(row)
            return row

    def checkpoint(self, item: ProductionRow, state: str, step: str, delay: int = 0) -> None:
        with self.factory() as db, db.begin():
            row = db.get(
                ProductionRow,
                (item.tenant_id, item.workspace_id, item.project_id, item.run_id, item.asset_id),
                with_for_update=True,
            )
            if row and row.lease == item.lease:
                row.data = dict(item.data)
                row.step = step
                row.state = state
                row.due_at = datetime.now(UTC) + timedelta(seconds=delay)
                row.lease = None
