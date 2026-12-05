from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import cast

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    UniqueConstraint,
    case,
    func,
    select,
    update,
)
from sqlalchemy.engine import CursorResult
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from server.xingjing_assets.contracts import (
    Asset,
    AssetKind,
    AssetReference,
    AssetSource,
    AssetVersion,
    FrozenScriptSnapshotRef,
    RightsEvidence,
    rights_expiry,
)
from server.xingjing_assets.errors import VersionConflict
from server.xingjing_assets.visual_identity import (
    VisualIdentity,
    identity_aliases,
    identity_anchor,
    identity_matches,
    identity_name,
)


class Base(DeclarativeBase):
    """独立 metadata；运行环境必须通过主线 Alembic 迁移建表。"""


class AssetRow(Base):
    __tablename__ = "xingjing_asset_records"
    __table_args__ = (
        Index("ix_xj_asset_scope_project", "tenant_id", "workspace_id", "owner_project_id", "asset_id"),
        CheckConstraint("revision >= 1", name="ck_xj_asset_revision_positive"),
    )

    tenant_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    asset_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    owner_project_id: Mapped[str] = mapped_column(String(128), nullable=False)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(512), nullable=False)
    source: Mapped[dict[str, object]] = mapped_column(JSON, nullable=False)
    frozen_snapshot: Mapped[dict[str, object]] = mapped_column(JSON, nullable=False)
    current_version_id: Mapped[str] = mapped_column(String(128), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)


class AssetVersionRow(Base):
    __tablename__ = "xingjing_asset_versions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "workspace_id", "asset_id"],
            [
                "xingjing_asset_records.tenant_id",
                "xingjing_asset_records.workspace_id",
                "xingjing_asset_records.asset_id",
            ],
            ondelete="RESTRICT",
        ),
        UniqueConstraint("tenant_id", "workspace_id", "asset_id", "sequence", name="uq_xj_asset_version_sequence"),
    )

    tenant_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    asset_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    version_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    content: Mapped[dict[str, object]] = mapped_column(JSON, nullable=False)
    content_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    change_note: Mapped[str] = mapped_column(String(2048), nullable=False)
    created_at: Mapped[str] = mapped_column(String(40), nullable=False)
    derived_from_version_id: Mapped[str | None] = mapped_column(String(128))


class RightsRow(Base):
    __tablename__ = "xingjing_asset_rights_records"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "workspace_id", "asset_id"],
            [
                "xingjing_asset_records.tenant_id",
                "xingjing_asset_records.workspace_id",
                "xingjing_asset_records.asset_id",
            ],
            ondelete="RESTRICT",
        ),
        Index("ix_xj_rights_sequence", "tenant_id", "workspace_id", "asset_id", "sequence", unique=True),
    )

    tenant_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    asset_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    rights_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    payload: Mapped[dict[str, object]] = mapped_column(JSON, nullable=False)


class ReferenceRow(Base):
    __tablename__ = "xingjing_asset_references"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "workspace_id", "asset_id"],
            [
                "xingjing_asset_records.tenant_id",
                "xingjing_asset_records.workspace_id",
                "xingjing_asset_records.asset_id",
            ],
            ondelete="RESTRICT",
        ),
        UniqueConstraint("tenant_id", "workspace_id", "asset_id", "project_id", name="uq_xj_asset_reference_project"),
    )

    tenant_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    asset_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    reference_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(128), nullable=False)
    payload: Mapped[dict[str, object]] = mapped_column(JSON, nullable=False)


class IdempotencyRow(Base):
    __tablename__ = "xingjing_asset_idempotency"
    __table_args__ = (Index("ix_xj_asset_idempotency_asset", "tenant_id", "workspace_id", "asset_id"),)

    tenant_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    operation_kind: Mapped[str] = mapped_column(String(32), primary_key=True)
    idempotency_key: Mapped[str] = mapped_column(String(255), primary_key=True)
    fingerprint: Mapped[str] = mapped_column(String(128), nullable=False)
    asset_id: Mapped[str] = mapped_column(String(128), nullable=False)
    result_payload: Mapped[dict[str, object]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class AuditRow(Base):
    __tablename__ = "xingjing_asset_audit_events"
    __table_args__ = (
        Index(
            "ix_xj_asset_audit_scope_object_time", "tenant_id", "workspace_id", "asset_id", "occurred_at", "event_id"
        ),
        Index("ix_xj_asset_audit_scope_request", "tenant_id", "workspace_id", "request_id"),
        Index("ix_xj_asset_audit_scope_actor", "tenant_id", "workspace_id", "actor_id", "occurred_at"),
    )

    tenant_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    event_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    request_id: Mapped[str] = mapped_column(String(255), nullable=False)
    actor_id: Mapped[str] = mapped_column(String(128), nullable=False)
    action: Mapped[str] = mapped_column(String(128), nullable=False)
    asset_id: Mapped[str] = mapped_column(String(128), nullable=False)
    result: Mapped[str] = mapped_column(String(32), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    before_payload: Mapped[dict[str, object]] = mapped_column(JSON, nullable=False)
    after_payload: Mapped[dict[str, object]] = mapped_column(JSON, nullable=False)


SessionFactory = Callable[[], Session]


def episode_appearances(tenant: str, workspace: str, project: str):
    """Successful casting choices are immutable entries in the extraction history."""
    return select(AuditRow.asset_id, AuditRow.after_payload).where(
        AuditRow.tenant_id == tenant,
        AuditRow.workspace_id == workspace,
        AuditRow.action == "asset.episodeAppearance",
        AuditRow.result == "succeeded",
        AuditRow.after_payload["appearance"]["project_id"].as_string() == project,
    )


@dataclass(frozen=True, slots=True)
class AssetScope:
    tenant_id: str
    workspace_id: str

    def __post_init__(self) -> None:
        if not self.tenant_id.strip() or not self.workspace_id.strip():
            raise ValueError("tenant_id and workspace_id are required")


@dataclass(frozen=True, slots=True)
class AssetAuditEvent:
    request_id: str
    actor_id: str
    action: str
    asset_id: str
    result: str
    occurred_at: datetime
    before_payload: dict[str, object]
    after_payload: dict[str, object]

    def __post_init__(self) -> None:
        if self.occurred_at.tzinfo is None or self.occurred_at.utcoffset() is None:
            raise ValueError("occurred_at must include a timezone")


@dataclass(frozen=True, slots=True)
class OperationClaim:
    claimed: bool
    status: str
    result: dict[str, object] | None = None
    public_events: tuple[dict, ...] = ()
    failure_reason: str | None = None


class SqlAlchemyAssetRepository:
    """资产聚合根的真实数据库仓储；所有读取和写入都必须携带租户作用域。"""

    def __init__(self, session_factory: SessionFactory) -> None:
        self._session_factory = session_factory

    def commit(
        self,
        scope: AssetScope,
        asset: Asset,
        *,
        expected_revision: int | None,
        idempotency_key: str,
        fingerprint: str,
        audit: AssetAuditEvent,
    ) -> tuple[Asset, bool]:
        self._assert_scope(scope, asset, audit)
        if not idempotency_key or not fingerprint:
            raise ValueError("idempotency_key and fingerprint are required")
        try:
            with self._session_factory() as session, session.begin():
                receipt = session.scalar(self._receipt_select(scope, idempotency_key))
                if receipt is not None:
                    self._assert_fingerprint(receipt, fingerprint)
                    return self._asset(cast(Mapping[str, object], receipt.result_payload)), True
                current = session.scalar(self._asset_select(scope, asset.asset_id))
                self._validate_transition(current, asset, expected_revision)
                if current is None:
                    session.add(self._asset_row(scope, asset))
                    self._append_children(session, scope, asset)
                else:
                    self._update_asset(session, scope, asset, expected_revision)
                    self._append_new_children(session, scope, current, asset)
                session.add(
                    IdempotencyRow(
                        tenant_id=scope.tenant_id,
                        workspace_id=scope.workspace_id,
                        operation_kind="asset.commit",
                        idempotency_key=idempotency_key,
                        fingerprint=fingerprint,
                        asset_id=asset.asset_id,
                        result_payload=asset.to_dict(),
                        created_at=audit.occurred_at,
                    )
                )
                session.add(self._audit_row(scope, audit, idempotency_key))
        except IntegrityError as error:
            replayed = self.replay(scope, idempotency_key=idempotency_key, fingerprint=fingerprint)
            if replayed is not None:
                return replayed, True
            raise VersionConflict("VERSION_CONFLICT") from error
        return asset, False

    def replay(self, scope: AssetScope, *, idempotency_key: str, fingerprint: str) -> Asset | None:
        with self._session_factory() as session:
            receipt = session.scalar(self._receipt_select(scope, idempotency_key))
            if receipt is None:
                return None
            self._assert_fingerprint(receipt, fingerprint)
            return self._asset(cast(Mapping[str, object], receipt.result_payload))

    def read_operation(
        self, scope: AssetScope, *, operation_kind: str, idempotency_key: str, fingerprint: str
    ) -> OperationClaim | None:
        """Read an authorized receipt without claiming, renewing or retrying it."""
        with self._session_factory() as session:
            row = session.get(IdempotencyRow, (scope.tenant_id, scope.workspace_id, operation_kind, idempotency_key))
            if row is None or row.fingerprint != fingerprint:
                return None
            claim = self._operation_result(row)
            updated = row.result_payload.get("updatedAt")
            if (
                claim.status == "running"
                and isinstance(updated, str)
                and datetime.fromisoformat(updated).timestamp() + 300 <= datetime.now(UTC).timestamp()
            ):
                return OperationClaim(False, "interrupted", public_events=claim.public_events)
            return claim

    def checkpoint_draft(
        self, scope: AssetScope, operation: str, key: str, fingerprint: str, events: list[dict]
    ) -> None:
        with self._session_factory() as session, session.begin():
            row = session.get(
                IdempotencyRow, (scope.tenant_id, scope.workspace_id, operation, key), with_for_update=True
            )
            if row and row.fingerprint == fingerprint and row.result_payload.get("status") == "running":
                row.result_payload = {
                    **row.result_payload,
                    "publicEvents": events,
                    "updatedAt": datetime.now(UTC).isoformat(),
                }

    def claim_operation(
        self,
        scope: AssetScope,
        *,
        operation_kind: str,
        idempotency_key: str,
        fingerprint: str,
        owner_id: str,
        now: datetime,
    ) -> OperationClaim:
        if not operation_kind.strip() or len(operation_kind) > 32:
            raise ValueError("OPERATION_KIND_INVALID")
        if not idempotency_key.strip() or len(fingerprint) != 64:
            raise ValueError("OPERATION_CLAIM_INVALID")
        try:
            with self._session_factory() as session, session.begin():
                key = (scope.tenant_id, scope.workspace_id, operation_kind, idempotency_key)
                row = session.get(IdempotencyRow, key, with_for_update=True)
                if row is None:
                    session.add(
                        IdempotencyRow(
                            tenant_id=scope.tenant_id,
                            workspace_id=scope.workspace_id,
                            operation_kind=operation_kind,
                            idempotency_key=idempotency_key,
                            fingerprint=fingerprint,
                            asset_id=owner_id,
                            result_payload={"status": "running", "attempts": 1, "updatedAt": now.isoformat()},
                            created_at=now,
                        )
                    )
                    return OperationClaim(True, "running")
                return self._operation_claim(row, fingerprint, now)
        except IntegrityError:
            with self._session_factory() as session, session.begin():
                row = session.get(
                    IdempotencyRow,
                    (scope.tenant_id, scope.workspace_id, operation_kind, idempotency_key),
                    with_for_update=True,
                )
                if row is None:
                    raise
                return self._operation_claim(row, fingerprint, now)

    def finish_operation(
        self,
        scope: AssetScope,
        *,
        operation_kind: str,
        idempotency_key: str,
        fingerprint: str,
        result: dict[str, object],
        now: datetime,
    ) -> None:
        with self._session_factory() as session, session.begin():
            row = session.get(
                IdempotencyRow,
                (scope.tenant_id, scope.workspace_id, operation_kind, idempotency_key),
                with_for_update=True,
            )
            if row is None or row.fingerprint != fingerprint:
                raise ValueError("OPERATION_CLAIM_NOT_FOUND")
            if row.result_payload.get("status") != "running":
                raise ValueError("OPERATION_NOT_RUNNING")
            row.result_payload = {
                "status": "succeeded",
                "result": result,
                **(
                    {"publicEvents": row.result_payload["publicEvents"]}
                    if row.result_payload.get("publicEvents")
                    else {}
                ),
                "updatedAt": now.isoformat(),
            }

    def fail_operation(
        self,
        scope: AssetScope,
        *,
        operation_kind: str,
        idempotency_key: str,
        fingerprint: str,
        reason: str,
        now: datetime,
    ) -> None:
        with self._session_factory() as session, session.begin():
            row = session.get(
                IdempotencyRow,
                (scope.tenant_id, scope.workspace_id, operation_kind, idempotency_key),
                with_for_update=True,
            )
            if row is None or row.fingerprint != fingerprint:
                raise ValueError("OPERATION_CLAIM_NOT_FOUND")
            row.result_payload = {
                "status": "failed",
                **(
                    {"publicEvents": row.result_payload["publicEvents"]}
                    if row.result_payload.get("publicEvents")
                    else {}
                ),
                "reason": reason[:1000],
                "attempts": self._operation_attempts(row),
                "updatedAt": now.isoformat(),
            }

    @staticmethod
    def _operation_claim(row: IdempotencyRow, fingerprint: str, now: datetime) -> OperationClaim:
        if row.fingerprint != fingerprint:
            raise ValueError("IDEMPOTENCY_KEY_REUSED")
        status = str(row.result_payload.get("status") or "running")
        updated_raw = row.result_payload.get("updatedAt")
        updated_at = datetime.fromisoformat(updated_raw) if isinstance(updated_raw, str) else row.created_at
        if updated_at.tzinfo is None:
            updated_at = updated_at.replace(tzinfo=UTC)
        if status == "failed" or (status == "running" and updated_at.timestamp() + 300 <= now.timestamp()):
            attempts = SqlAlchemyAssetRepository._operation_attempts(row) + 1
            row.result_payload = {"status": "running", "attempts": attempts, "updatedAt": now.isoformat()}
            return OperationClaim(True, "running")
        return SqlAlchemyAssetRepository._operation_result(row)

    @staticmethod
    def _operation_result(row: IdempotencyRow) -> OperationClaim:
        result = row.result_payload.get("result")
        status = str(row.result_payload.get("status") or "running")
        events = row.result_payload.get("publicEvents")
        reason = row.result_payload.get("reason")
        return OperationClaim(
            False,
            status,
            dict(result) if isinstance(result, Mapping) else None,
            tuple(item for item in events if isinstance(item, dict)) if isinstance(events, list) else (),
            reason if isinstance(reason, str) else None,
        )

    @staticmethod
    def _operation_attempts(row: IdempotencyRow) -> int:
        value = row.result_payload.get("attempts")
        return value if isinstance(value, int) and value > 0 else 1

    def get(self, scope: AssetScope, asset_id: str) -> Asset | None:
        with self._session_factory() as session:
            row = session.scalar(self._asset_select(scope, asset_id))
            return None if row is None else self._load_asset(session, scope, row)

    def visual_identities(self, scope: AssetScope, project: str) -> dict[str, VisualIdentity]:
        with self._session_factory() as session:
            rows = session.execute(
                select(
                    AssetRow.asset_id, AssetRow.name, AssetRow.kind, AssetVersionRow.version_id, AssetVersionRow.content
                )
                .join(
                    AssetVersionRow,
                    (AssetVersionRow.tenant_id == AssetRow.tenant_id)
                    & (AssetVersionRow.workspace_id == AssetRow.workspace_id)
                    & (AssetVersionRow.asset_id == AssetRow.asset_id)
                    & (AssetVersionRow.version_id == AssetRow.current_version_id),
                )
                .where(
                    AssetRow.tenant_id == scope.tenant_id,
                    AssetRow.workspace_id == scope.workspace_id,
                    AssetRow.owner_project_id == project,
                )
                .order_by(AssetRow.asset_id)
            )
            return {
                asset_id: VisualIdentity(
                    name,
                    kind,
                    identity_aliases(content),
                    identity_anchor(content),
                    version_id,
                    str(content.get("description") or ""),
                )
                for asset_id, name, kind, version_id, content in rows
            }

    def casting_matches(
        self, scope: AssetScope, project: str, assets: tuple[Asset, ...]
    ) -> dict[tuple[str, str], list[str]]:
        if not assets:
            return {}
        indexed = identity_matches(self.visual_identities(scope, project))
        return {
            (asset.kind.value, identity_name(asset.name)): indexed.get(
                (asset.kind.value, identity_name(asset.name)), []
            )
            for asset in assets
        }

    def appearance_details(self, scope: AssetScope, project: str, snapshot_id: str) -> dict[str, dict]:
        query = (
            episode_appearances(scope.tenant_id, scope.workspace_id, project)
            .where(
                AuditRow.after_payload["appearance"]["snapshot_id"].as_string() == snapshot_id,
            )
            .order_by(AuditRow.occurred_at, AuditRow.event_id)
        )
        with self._session_factory() as session:
            details: dict[str, dict] = {}
            for identity, payload in session.execute(query):
                replaced = list(details.get(identity, {}).get("superseded", ()))
                if payload.get("replaces") and payload["replaces"] not in replaced:
                    replaced.append(payload["replaces"])
                details[identity] = {**payload, "superseded": replaced}
            return details

    def snapshot_members(
        self, scope: AssetScope, project: str, snapshot_id: str
    ) -> tuple[tuple[Asset, FrozenScriptSnapshotRef], ...]:
        details = self.appearance_details(scope, project, snapshot_id)
        superseded = {old for value in details.values() for old in value["superseded"]}
        with self._session_factory() as session:
            rows = session.scalars(
                select(AssetRow)
                .where(
                    AssetRow.tenant_id == scope.tenant_id,
                    AssetRow.workspace_id == scope.workspace_id,
                    AssetRow.owner_project_id == project,
                    (AssetRow.frozen_snapshot["snapshot_id"].as_string() == snapshot_id)
                    | AssetRow.asset_id.in_(tuple(details)),
                )
                .order_by(AssetRow.asset_id)
            )
            return tuple(
                (
                    self._load_asset(session, scope, row),
                    FrozenScriptSnapshotRef.from_dict(
                        details[row.asset_id]["appearance"] if row.asset_id in details else row.frozen_snapshot
                    ),
                )
                for row in rows
                if row.asset_id not in superseded
            )

    def record_appearance(
        self,
        scope: AssetScope,
        asset: Asset,
        snapshot: FrozenScriptSnapshotRef,
        *,
        actor: str,
        request: str,
        key: str,
        fingerprint: str,
        decision: str,
        description: str,
        reviewed: Asset | None = None,
    ) -> None:
        if (snapshot.workspace_id, snapshot.project_id) != (scope.workspace_id, asset.owner_project_id):
            raise ValueError("appearance is outside the asset's project")
        now = datetime.now(UTC)
        try:
            with self._session_factory() as session, session.begin():
                receipt = session.scalar(self._receipt_select(scope, key))
                if receipt is not None:
                    self._assert_fingerprint(receipt, fingerprint)
                    return
                expected = {asset.asset_id: asset.revision}
                if reviewed is not None:
                    expected[reviewed.asset_id] = reviewed.revision
                for identity in sorted(expected):
                    row = session.scalar(self._asset_select(scope, identity).with_for_update())
                    if row is None or row.revision != expected[identity]:
                        raise VersionConflict("VERSION_CONFLICT")
                if reviewed is not None:
                    replaced = episode_appearances(scope.tenant_id, scope.workspace_id, asset.owner_project_id).where(
                        AuditRow.after_payload["appearance"]["snapshot_id"].as_string() == snapshot.snapshot_id,
                        AuditRow.after_payload["replaces"].as_string().in_(tuple(expected)),
                    )
                    if session.execute(replaced.limit(1)).first():
                        raise VersionConflict("VERSION_CONFLICT")
                payload: dict[str, object] = {
                    "appearance": snapshot.to_dict(),
                    "decision": decision,
                    "description": description,
                    "name": asset.name,
                    "revision": asset.revision,
                    "versionId": asset.current_version_id,
                }
                if reviewed is not None and reviewed.asset_id != asset.asset_id:
                    payload["replaces"] = reviewed.asset_id
                audit = AssetAuditEvent(
                    request, actor, "asset.episodeAppearance", asset.asset_id, "succeeded", now, {}, payload
                )
                entry = self._audit_row(scope, audit, key)
                if reviewed is not None:
                    # Two reviewers can choose different profiles from the same open episode list.
                    origin = json.dumps([asset.owner_project_id, snapshot.snapshot_id, reviewed.asset_id])
                    entry.event_id = "casting-review:" + hashlib.sha256(origin.encode()).hexdigest()
                session.add(entry)
                session.add(
                    IdempotencyRow(
                        tenant_id=scope.tenant_id,
                        workspace_id=scope.workspace_id,
                        operation_kind="asset.commit",
                        idempotency_key=key,
                        fingerprint=fingerprint,
                        asset_id=asset.asset_id,
                        result_payload=asset.to_dict(),
                        created_at=now,
                    )
                )
        except IntegrityError as error:
            if not self.replay(scope, idempotency_key=key, fingerprint=fingerprint):
                raise VersionConflict("VERSION_CONFLICT") from error

    def list_for_project(
        self,
        scope: AssetScope,
        project_id: str,
        *,
        search: str | None = None,
        kind: AssetKind | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[Asset, ...]:
        return self.library_page(scope, project_id=project_id, search=search, kind=kind, limit=limit, offset=offset)[0]

    def list_for_workspace(
        self,
        scope: AssetScope,
        *,
        search: str | None = None,
        kind: AssetKind | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[Asset, ...]:
        return self.library_page(scope, search=search, kind=kind, limit=limit, offset=offset)[0]

    def library_page(
        self,
        scope: AssetScope,
        *,
        project_id: str | None = None,
        search: str | None = None,
        kind: AssetKind | None = None,
        rights: str | None = None,
        episode_versions: tuple[str, ...] | None = None,
        shot_assets: tuple[str, ...] = (),
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[tuple[Asset, ...], int]:
        if not 1 <= limit <= 201 or offset < 0:
            raise ValueError("invalid asset page")
        query = select(AssetRow).where(
            AssetRow.tenant_id == scope.tenant_id, AssetRow.workspace_id == scope.workspace_id
        )
        if project_id is not None:
            referenced = select(ReferenceRow.asset_id).where(
                ReferenceRow.tenant_id == scope.tenant_id,
                ReferenceRow.workspace_id == scope.workspace_id,
                ReferenceRow.project_id == project_id,
            )
            query = query.where((AssetRow.owner_project_id == project_id) | AssetRow.asset_id.in_(referenced))
        appearances = None
        if episode_versions is not None:
            appearances = episode_appearances(scope.tenant_id, scope.workspace_id, project_id or "").where(
                AuditRow.after_payload["appearance"]["script_version_id"].as_string().in_(episode_versions)
            )
            replaced = AuditRow.after_payload["replaces"].as_string()
            query = query.where(
                (
                    (
                        (
                            (AssetRow.owner_project_id == project_id)
                            & AssetRow.frozen_snapshot["script_version_id"].as_string().in_(episode_versions)
                        )
                        | AssetRow.asset_id.in_(appearances.with_only_columns(AuditRow.asset_id))
                    )
                    & AssetRow.asset_id.not_in(appearances.with_only_columns(replaced).where(replaced.is_not(None)))
                )
                | AssetRow.asset_id.in_(shot_assets)
            )
        if search and search.strip():
            query = query.where(AssetRow.name.icontains(search.strip(), autoescape=True))
        if kind is not None:
            query = query.where(AssetRow.kind == kind.value)
        if rights:
            status = RightsRow.payload["status"].as_string()
            latest = (
                select(
                    case(
                        (status.in_(("pending", "verified")) & (RightsRow.expires_at <= datetime.now(UTC)), "expired"),
                        (status == "rejected", "blocked"),
                        else_=status,
                    )
                )
                .where(
                    RightsRow.tenant_id == AssetRow.tenant_id,
                    RightsRow.workspace_id == AssetRow.workspace_id,
                    RightsRow.asset_id == AssetRow.asset_id,
                )
                .order_by(RightsRow.sequence.desc())
                .limit(1)
                .correlate(AssetRow)
                .scalar_subquery()
            )
            query = query.where(func.coalesce(latest, "missing") == rights)
        with self._session_factory() as session:
            total = session.scalar(select(func.count()).select_from(query.subquery())) or 0
            order = (AssetRow.asset_id,) if project_id else (AssetRow.owner_project_id, AssetRow.asset_id)
            if appearances is not None:
                reviewed = appearances.with_only_columns(AuditRow.asset_id).where(
                    AuditRow.after_payload["decision"].as_string().in_(("reused", "reviewed"))
                )
                order = (case((AssetRow.asset_id.in_(reviewed), 1), else_=0), *order)
            rows = session.scalars(query.order_by(*order).offset(offset).limit(limit)).all()
            return tuple(self._load_asset(session, scope, row) for row in rows), total

    def extraction_history(
        self, scope: AssetScope, project_id: str, script_version_id: str, operation_id: str | None
    ) -> dict[str, object]:
        """Read saved extractions from the original create events, including retried writes."""
        events = (
            select(AuditRow.event_id, AuditRow.request_id, AuditRow.occurred_at)
            .select_from(AuditRow)
            .join(
                AssetRow,
                (AssetRow.tenant_id == AuditRow.tenant_id)
                & (AssetRow.workspace_id == AuditRow.workspace_id)
                & (AssetRow.asset_id == AuditRow.asset_id),
            )
            .where(
                AuditRow.tenant_id == scope.tenant_id,
                AuditRow.workspace_id == scope.workspace_id,
                AuditRow.action.in_(("asset.extractAssets", "asset.episodeAppearance")),
                AuditRow.result == "succeeded",
                AssetRow.owner_project_id == project_id,
                (
                    (AuditRow.action == "asset.extractAssets")
                    & (AssetRow.frozen_snapshot["script_version_id"].as_string() == script_version_id)
                )
                | (
                    (AuditRow.action == "asset.episodeAppearance")
                    & (AuditRow.after_payload["appearance"]["script_version_id"].as_string() == script_version_id)
                ),
            )
        )
        saved_at: dict[str, datetime] = {}
        counts: dict[str, int] = {}
        selected = operation_id
        selected_events: list[str] = []
        with self._session_factory() as session:
            for event_id, request_id, occurred_at in session.execute(
                events.order_by(AuditRow.occurred_at.desc(), AuditRow.event_id.desc())
            ):
                # Each extracted asset is committed with <operation key>:extract:<kind>:<name digest>.
                key, separator, _ = event_id.removeprefix(f"{request_id}:").rpartition(":extract:")
                if not separator or not key:
                    continue
                run = f"asset-extract:{key}"
                saved_at.setdefault(run, occurred_at)
                counts[run] = counts.get(run, 0) + 1
                if selected is None:
                    selected = run
                if run == selected:
                    selected_events.append(event_id)

            runs = [
                {
                    "operationId": run,
                    "savedAt": stamp.replace(tzinfo=UTC).isoformat() if stamp.tzinfo is None else stamp.isoformat(),
                    "count": counts[run],
                }
                for run, stamp in saved_at.items()
            ]
            if not selected_events:
                return {"runs": runs, "batch": None}
            rows = session.execute(
                events.with_only_columns(
                    AuditRow.asset_id,
                    AuditRow.after_payload["name"].as_string(),
                    AssetRow.kind,
                    AuditRow.after_payload["revision"].as_integer(),
                    func.coalesce(
                        AuditRow.after_payload["description"].as_string(),
                        AuditRow.after_payload["versions"][0]["content"]["description"].as_string(),
                    ),
                    AuditRow.after_payload["decision"].as_string(),
                )
                .where(AuditRow.event_id.in_(selected_events))
                .order_by(AuditRow.occurred_at, AuditRow.asset_id)
            )
            items = [
                {
                    "id": asset_id,
                    "name": name,
                    "type": kind,
                    "version": revision,
                    "description": description,
                    "status": "succeeded",
                    **({"casting": decision} if decision else {}),
                }
                for asset_id, name, kind, revision, description, decision in rows
            ]
            return {
                "runs": runs,
                "batch": {"operationId": selected, "succeeded": len(items), "failed": 0, "items": items},
            }

    def list_audit(
        self,
        scope: AssetScope,
        *,
        asset_id: str | None = None,
        request_id: str | None = None,
        actor_id: str | None = None,
        action: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[AssetAuditEvent, ...]:
        if limit < 1 or limit > 200 or offset < 0:
            raise ValueError("invalid asset audit page")
        with self._session_factory() as session:
            query = select(AuditRow).where(
                AuditRow.tenant_id == scope.tenant_id, AuditRow.workspace_id == scope.workspace_id
            )
            if asset_id is not None:
                query = query.where(AuditRow.asset_id == asset_id)
            if request_id is not None:
                query = query.where(AuditRow.request_id == request_id)
            if actor_id is not None:
                query = query.where(AuditRow.actor_id == actor_id)
            if action is not None:
                query = query.where(AuditRow.action == action)
            rows = session.scalars(
                query.order_by(AuditRow.occurred_at.desc(), AuditRow.event_id.desc()).offset(offset).limit(limit)
            ).all()
            return tuple(self._audit(row) for row in rows)

    @staticmethod
    def _assert_scope(scope: AssetScope, asset: Asset, audit: AssetAuditEvent) -> None:
        if asset.workspace_id != scope.workspace_id or audit.asset_id != asset.asset_id:
            raise ValueError("asset and audit must belong to the supplied workspace and asset")

    @staticmethod
    def _assert_fingerprint(receipt: IdempotencyRow, fingerprint: str) -> None:
        if receipt.fingerprint != fingerprint:
            raise VersionConflict("IDEMPOTENCY_CONFLICT")

    @staticmethod
    def _asset_select(scope: AssetScope, asset_id: str):
        return select(AssetRow).where(
            AssetRow.tenant_id == scope.tenant_id,
            AssetRow.workspace_id == scope.workspace_id,
            AssetRow.asset_id == asset_id,
        )

    @staticmethod
    def _receipt_select(scope: AssetScope, idempotency_key: str):
        return select(IdempotencyRow).where(
            IdempotencyRow.tenant_id == scope.tenant_id,
            IdempotencyRow.workspace_id == scope.workspace_id,
            IdempotencyRow.operation_kind == "asset.commit",
            IdempotencyRow.idempotency_key == idempotency_key,
        )

    @staticmethod
    def _validate_transition(current: AssetRow | None, asset: Asset, expected_revision: int | None) -> None:
        if current is None:
            if expected_revision is not None or asset.revision != 1:
                raise VersionConflict("VERSION_CONFLICT")
            return
        if expected_revision != current.revision or asset.revision != current.revision + 1:
            raise VersionConflict("VERSION_CONFLICT")

    @staticmethod
    def _asset_row(scope: AssetScope, asset: Asset) -> AssetRow:
        return AssetRow(
            tenant_id=scope.tenant_id,
            workspace_id=scope.workspace_id,
            asset_id=asset.asset_id,
            owner_project_id=asset.owner_project_id,
            kind=asset.kind.value,
            name=asset.name,
            source=asset.source.to_dict(),
            frozen_snapshot=asset.frozen_snapshot.to_dict(),
            current_version_id=asset.current_version_id,
            revision=asset.revision,
        )

    @staticmethod
    def _append_children(session: Session, scope: AssetScope, asset: Asset, rights_offset: int = 0) -> None:
        for version in asset.versions:
            session.add(SqlAlchemyAssetRepository._version_row(scope, asset.asset_id, version))
        for sequence, rights in enumerate(asset.rights, start=rights_offset + 1):
            session.add(
                RightsRow(
                    tenant_id=scope.tenant_id,
                    workspace_id=scope.workspace_id,
                    asset_id=asset.asset_id,
                    rights_id=rights.rights_id,
                    sequence=sequence,
                    expires_at=rights_expiry(rights.valid_until),
                    payload=rights.to_dict(),
                )
            )
        for reference in asset.references:
            session.add(SqlAlchemyAssetRepository._reference_row(scope, reference))

    def _append_new_children(self, session: Session, scope: AssetScope, current: AssetRow, asset: Asset) -> None:
        stored = self._load_asset(session, scope, current)
        if (
            asset.source != stored.source
            or asset.frozen_snapshot != stored.frozen_snapshot
            or asset.owner_project_id != stored.owner_project_id
            or asset.kind != stored.kind
            or asset.versions[: len(stored.versions)] != stored.versions
            or asset.rights[: len(stored.rights)] != stored.rights
            or asset.references[: len(stored.references)] != stored.references
        ):
            raise VersionConflict("IMMUTABLE_HISTORY_CONFLICT")
        self._append_children(
            session,
            scope,
            Asset(
                asset.asset_id,
                asset.workspace_id,
                asset.owner_project_id,
                asset.kind,
                asset.name,
                asset.source,
                asset.frozen_snapshot,
                asset.current_version_id,
                asset.revision,
                asset.versions[len(stored.versions) :],
                asset.rights[len(stored.rights) :],
                asset.references[len(stored.references) :],
            ),
            rights_offset=len(stored.rights),
        )

    @staticmethod
    def _update_asset(session: Session, scope: AssetScope, asset: Asset, expected_revision: int | None) -> None:
        result = cast(
            CursorResult[object],
            session.execute(
                update(AssetRow)
                .where(
                    AssetRow.tenant_id == scope.tenant_id,
                    AssetRow.workspace_id == scope.workspace_id,
                    AssetRow.asset_id == asset.asset_id,
                    AssetRow.revision == expected_revision,
                )
                .values(name=asset.name, current_version_id=asset.current_version_id, revision=asset.revision)
            ),
        )
        if result.rowcount != 1:
            raise VersionConflict("VERSION_CONFLICT")

    @staticmethod
    def _version_row(scope: AssetScope, asset_id: str, version: AssetVersion) -> AssetVersionRow:
        return AssetVersionRow(
            tenant_id=scope.tenant_id,
            workspace_id=scope.workspace_id,
            asset_id=asset_id,
            version_id=version.version_id,
            sequence=version.sequence,
            content=version.content,
            content_sha256=version.content_sha256,
            change_note=version.change_note,
            created_at=version.created_at,
            derived_from_version_id=version.derived_from_version_id,
        )

    @staticmethod
    def _reference_row(scope: AssetScope, reference: AssetReference) -> ReferenceRow:
        return ReferenceRow(
            tenant_id=scope.tenant_id,
            workspace_id=scope.workspace_id,
            asset_id=reference.asset_id,
            reference_id=reference.reference_id,
            project_id=reference.project_id,
            payload=reference.to_dict(),
        )

    @staticmethod
    def _audit_row(scope: AssetScope, audit: AssetAuditEvent, idempotency_key: str) -> AuditRow:
        return AuditRow(
            tenant_id=scope.tenant_id,
            workspace_id=scope.workspace_id,
            event_id=f"{audit.request_id}:{idempotency_key}",
            request_id=audit.request_id,
            actor_id=audit.actor_id,
            action=audit.action,
            asset_id=audit.asset_id,
            result=audit.result,
            occurred_at=audit.occurred_at,
            before_payload=audit.before_payload,
            after_payload=audit.after_payload,
        )

    def _load_asset(self, session: Session, scope: AssetScope, row: AssetRow) -> Asset:
        versions = session.scalars(
            select(AssetVersionRow)
            .where(
                AssetVersionRow.tenant_id == scope.tenant_id,
                AssetVersionRow.workspace_id == scope.workspace_id,
                AssetVersionRow.asset_id == row.asset_id,
            )
            .order_by(AssetVersionRow.sequence)
        ).all()
        rights = session.scalars(
            select(RightsRow)
            .where(
                RightsRow.tenant_id == scope.tenant_id,
                RightsRow.workspace_id == scope.workspace_id,
                RightsRow.asset_id == row.asset_id,
            )
            .order_by(RightsRow.sequence)
        ).all()
        references = session.scalars(
            select(ReferenceRow)
            .where(
                ReferenceRow.tenant_id == scope.tenant_id,
                ReferenceRow.workspace_id == scope.workspace_id,
                ReferenceRow.asset_id == row.asset_id,
            )
            .order_by(ReferenceRow.reference_id)
        ).all()
        return Asset(
            row.asset_id,
            row.workspace_id,
            row.owner_project_id,
            AssetKind(row.kind),
            row.name,
            AssetSource.from_dict(cast(dict[str, object], row.source)),
            FrozenScriptSnapshotRef.from_dict(cast(dict[str, object], row.frozen_snapshot)),
            row.current_version_id,
            row.revision,
            tuple(
                AssetVersion(
                    item.version_id,
                    item.sequence,
                    item.content,
                    item.content_sha256,
                    item.change_note,
                    item.created_at,
                    item.derived_from_version_id,
                )
                for item in versions
            ),
            tuple(RightsEvidence.from_dict(cast(dict[str, object], item.payload)) for item in rights),
            tuple(AssetReference.from_dict(cast(dict[str, object], item.payload)) for item in references),
        )

    @staticmethod
    def _asset(payload: Mapping[str, object]) -> Asset:
        return Asset.from_dict(cast(dict[str, object], dict(payload)))

    @staticmethod
    def _audit(row: AuditRow) -> AssetAuditEvent:
        occurred_at = row.occurred_at
        if occurred_at.tzinfo is None or occurred_at.utcoffset() is None:
            occurred_at = occurred_at.replace(tzinfo=UTC)
        return AssetAuditEvent(
            row.request_id,
            row.actor_id,
            row.action,
            row.asset_id,
            row.result,
            occurred_at.astimezone(UTC),
            cast(dict[str, object], row.before_payload),
            cast(dict[str, object], row.after_payload),
        )
