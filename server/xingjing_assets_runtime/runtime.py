"""Production-only M04 composition: no memory and no file repository fallback."""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
import tempfile
from collections.abc import Awaitable, Callable
from dataclasses import replace
from pathlib import Path

from fastapi import APIRouter, Request
from sqlalchemy import create_engine, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from server.xingjing_assets.contracts import FrozenScriptSnapshotRef
from server.xingjing_assets_http import create_asset_router, create_unavailable_asset_router
from server.xingjing_assets_persistence import AssetScope, SqlAlchemyAssetRepository
from server.xingjing_assets_persistence.production import AssetProductionOrders, project_style
from server.xingjing_content.recognition import is_reading_script
from server.xingjing_content_persistence.repository import ScriptRow, ScriptVersionRow
from server.xingjing_generation import GenerationRequest, GenerationTask
from server.xingjing_generation.contracts import TaskStatus
from server.xingjing_generation.creative_trace import CreativeTrace
from server.xingjing_generation_persistence import GeneratedAsset
from server.xingjing_identity_context import (
    PlatformSessionGateway,
    TrustedWorkspaceContext,
    TrustedWorkspaceContextResolver,
)
from server.xingjing_platform_persistence.persistence import ProjectRow
from server.xingjing_storyboard_persistence import SqlAlchemyStoryboardRepository

SessionFactory = Callable[[], Session]
TrustedContextResolver = Callable[[Request], Awaitable[TrustedWorkspaceContext]]
GenerationSubmitter = Callable[..., Awaitable[GenerationTask]]
GenerationTraceDescriber = Callable[
    [TrustedWorkspaceContext, GenerationRequest, CreativeTrace], Awaitable[CreativeTrace]
]
GenerationAssetResolver = Callable[..., Awaitable[tuple[GeneratedAsset, str]]]
GenerationTaskResolver = Callable[..., Awaitable[GenerationTask]]
ImageProgressReader = Callable[[TrustedWorkspaceContext, str, list[str]], Awaitable[dict[str, dict]]]


class LocalAssetEvidenceStorage:
    """Scoped, durable evidence storage used before an S3/OSS adapter is supplied."""

    _SAFE_SEGMENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

    def __init__(self, root: str | Path) -> None:
        candidate = Path(root).expanduser()
        if not candidate.is_absolute():
            raise ValueError("ASSET_EVIDENCE_ROOT_MUST_BE_ABSOLUTE")
        self._root = candidate.resolve()
        self._root.mkdir(parents=True, exist_ok=True)

    def put(self, context: TrustedWorkspaceContext, project_id: str, content: bytes) -> tuple[str, str]:
        if not content:
            raise ValueError("RIGHTS_EVIDENCE_EMPTY")
        digest = hashlib.sha256(content).hexdigest()
        key = f"rights/{digest}/content"
        target = self._path(context, project_id, key)
        target.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary_name = tempfile.mkstemp(prefix=".upload-", dir=target.parent)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary_name, target)
        except BaseException:
            try:
                os.unlink(temporary_name)
            except FileNotFoundError:
                pass
            raise
        return key, digest

    def read(self, context: TrustedWorkspaceContext, project_id: str, key: str, digest: str) -> bytes | None:
        if not re.fullmatch(r"[0-9a-f]{64}", digest) or key != f"rights/{digest}/content":
            return None
        try:
            data = self._path(context, project_id, key).read_bytes()
        except FileNotFoundError:
            return None
        return data if hashlib.sha256(data).hexdigest() == digest else None

    def verify(self, context: TrustedWorkspaceContext, project_id: str, key: str, expected_sha256: str) -> bool:
        return self.read(context, project_id, key, expected_sha256) is not None

    def _path(self, context: TrustedWorkspaceContext, project_id: str, key: str) -> Path:
        segments = (context.tenant_id, context.workspace_id, project_id)
        if any(not self._SAFE_SEGMENT.fullmatch(value) for value in segments):
            raise ValueError("INVALID_OBJECT_STORAGE_PATH")
        candidate = (self._root / context.tenant_id / context.workspace_id / project_id / key).resolve()
        try:
            candidate.relative_to(self._root)
        except ValueError as error:
            raise ValueError("INVALID_OBJECT_STORAGE_PATH") from error
        return candidate


class AssetRuntimeConfigurationError(RuntimeError):
    """Raised when M04 cannot use its required production dependencies."""


class AssetRuntime:
    def __init__(
        self,
        *,
        repository: SqlAlchemyAssetRepository | None,
        storyboards: SqlAlchemyStoryboardRepository | None,
        session_factory: SessionFactory | None,
        context_resolver: TrustedContextResolver | None,
        generation_submitter: GenerationSubmitter | None = None,
        generation_trace_describer: GenerationTraceDescriber | None = None,
        generation_asset_resolver: GenerationAssetResolver | None = None,
        generation_task_resolver: GenerationTaskResolver | None = None,
        image_progress: ImageProgressReader | None = None,
        evidence_storage: LocalAssetEvidenceStorage | None = None,
        unavailable_code: str | None = None,
        close: Callable[[], None] | None = None,
    ) -> None:
        self.repository = repository
        self.storyboards = storyboards
        self.session_factory = session_factory
        self.orders = AssetProductionOrders(session_factory) if session_factory else None
        self._workers: list[asyncio.Task[None]] = []
        self._image_progress = image_progress
        self.context_resolver = context_resolver
        self._generation_submitter = generation_submitter
        self._generation_trace_describer = generation_trace_describer
        self._generation_asset_resolver = generation_asset_resolver
        self._generation_task_resolver = generation_task_resolver
        self._evidence_storage = evidence_storage
        self.unavailable_code = unavailable_code
        self._close = close
        self._router = (
            create_unavailable_asset_router(unavailable_code) if unavailable_code else create_asset_router(self)
        )

    @property
    def available(self) -> bool:
        return self.unavailable_code is None

    def router(self) -> APIRouter:
        return self._router

    async def resolve_context(self, request: Request, project_id: str) -> TrustedWorkspaceContext:
        if self.unavailable_code or self.context_resolver is None or self.session_factory is None:
            raise AssetRuntimeConfigurationError(self.unavailable_code or "ASSET_RUNTIME_UNAVAILABLE")
        context = await self.context_resolver(request)
        if not await asyncio.to_thread(self.project_exists, context, project_id):
            raise LookupError("PROJECT_NOT_FOUND")
        return context

    async def resolve_workspace_context(self, request: Request, workspace_id: str) -> TrustedWorkspaceContext:
        """Resolve an active trusted workspace for workspace-wide asset reads."""
        if self.unavailable_code or self.context_resolver is None:
            raise AssetRuntimeConfigurationError(self.unavailable_code or "ASSET_RUNTIME_UNAVAILABLE")
        context = await self.context_resolver(request)
        if context.workspace_id != workspace_id:
            raise LookupError("WORKSPACE_NOT_FOUND")
        return context

    async def submit_generation(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        request: GenerationRequest,
        *,
        idempotency_key: str,
        expected_quote: tuple[str, int, int | None] | None = None,
    ) -> GenerationTask:
        if self._generation_submitter is None:
            raise AssetRuntimeConfigurationError("ASSET_GENERATION_SUBMISSION_UNAVAILABLE")
        return await self._generation_submitter(
            context,
            project_id,
            request,
            idempotency_key=idempotency_key,
            **({"expected_quote": expected_quote} if expected_quote is not None else {}),
        )

    async def describe_generation_trace(
        self, context: TrustedWorkspaceContext, request: GenerationRequest, trace: CreativeTrace
    ) -> CreativeTrace:
        if self._generation_trace_describer is None:
            return trace
        return await self._generation_trace_describer(context, request, trace)

    async def resolve_generated_asset(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        generated_asset_id: str,
        source_asset_id: str,
        *,
        character_artwork_only: bool = False,
    ) -> GeneratedAsset:
        if self._generation_asset_resolver is None or self._generation_task_resolver is None:
            raise AssetRuntimeConfigurationError("ASSET_GENERATION_OUTPUT_UNAVAILABLE")
        asset, _path = await self._generation_asset_resolver(context, project_id, generated_asset_id)
        task = await self._generation_task_resolver(context, project_id, asset.task_id)
        source_version_id = task.request.parameters.get("source_version_id")
        source_digest = task.request.parameters.get("source_content_sha256") or next(
            (
                reference.asset_content_sha256
                for reference in task.request.input_asset_references
                if reference.asset_id == source_asset_id and reference.asset_version_id == source_version_id
            ),
            None,
        )
        asset_production = (
            (
                task.request.capability in {"character_turnaround", "character_expressions"}
                or (
                    task.request.capability == "image_generation"
                    and task.request.parameters.get("asset_operation") == "reference_image"
                )
            )
            and task.request.parameters.get("asset_id") == source_asset_id
            and bool(source_version_id)
            and bool(source_digest)
        )
        if character_artwork_only and (not asset_production or task.status is not TaskStatus.SUCCEEDED):
            raise LookupError("GENERATED_ASSET_NOT_FOUND")
        if asset_production:
            original = (
                self.repository.get(AssetScope(context.tenant_id, context.workspace_id), source_asset_id)
                if self.repository
                else None
            )
            source_version = (
                next(
                    (item for item in original.versions if item.version_id == source_version_id),
                    None,
                )
                if original
                else None
            )
            if (
                original is None
                or original.owner_project_id != project_id
                or source_version is None
                or source_version.content_sha256 != source_digest
                or asset.media_type != "image"
            ):
                raise LookupError("GENERATED_ASSET_NOT_FOUND")
        if (
            source_asset_id not in task.request.input_asset_ids and not asset_production
        ) or generated_asset_id not in task.output_asset_ids:
            raise LookupError("GENERATED_ASSET_NOT_FOUND")
        metadata = {**asset.metadata, "capability": task.request.capability}
        direction = task.request.parameters.get("direction")
        if asset_production and isinstance(direction, str) and direction and direction in task.request.prompt:
            metadata["creatorDirection"] = direction
        return replace(asset, metadata=metadata)

    def store_rights_evidence(
        self, context: TrustedWorkspaceContext, project_id: str, content: bytes
    ) -> tuple[str, str]:
        if self._evidence_storage is None:
            raise AssetRuntimeConfigurationError("ASSET_EVIDENCE_STORAGE_UNAVAILABLE")
        return self._evidence_storage.put(context, project_id, content)

    def read_rights_evidence(
        self, context: TrustedWorkspaceContext, project_id: str, key: str, sha256: str
    ) -> bytes | None:
        return self._evidence_storage.read(context, project_id, key, sha256) if self._evidence_storage else None

    def verify_rights_evidence(self, context: TrustedWorkspaceContext, project_id: str, key: str, sha256: str) -> bool:
        return self._evidence_storage is not None and self._evidence_storage.verify(context, project_id, key, sha256)

    def project_exists(self, context: TrustedWorkspaceContext, project_id: str) -> bool:
        assert self.session_factory is not None
        try:
            with self.session_factory() as session:
                return (
                    session.scalar(
                        select(ProjectRow.id).where(
                            ProjectRow.id == project_id,
                            ProjectRow.tenant_id == context.tenant_id,
                            ProjectRow.workspace_id == context.workspace_id,
                            ProjectRow.deleted_at.is_(None),
                        )
                    )
                    is not None
                )
        except SQLAlchemyError as error:
            raise AssetRuntimeConfigurationError("ASSET_RUNTIME_UNAVAILABLE") from error

    def list_frozen_scripts(self, context: TrustedWorkspaceContext, project_id: str) -> list[dict[str, object]]:
        assert self.session_factory is not None
        query = (
            select(ScriptRow.script_id, ScriptRow.title, ScriptVersionRow.number, ScriptVersionRow.analysis)
            .join(
                ScriptVersionRow,
                (ScriptVersionRow.workspace_id == ScriptRow.workspace_id)
                & (ScriptVersionRow.script_id == ScriptRow.script_id)
                & (ScriptVersionRow.number == ScriptRow.locked_version_number),
            )
            .where(ScriptRow.workspace_id == context.workspace_id, ScriptRow.project_id == project_id)
            .order_by(ScriptRow.title, ScriptRow.script_id)
        )
        try:
            with self.session_factory() as session:
                return [
                    {
                        "id": f"{script_id}@{number}",
                        "title": title,
                        "version": number,
                        "readingScript": is_reading_script(analysis.get("locations"), analysis.get("dialogue_count")),
                    }
                    for script_id, title, number, analysis in session.execute(query)
                ]
        except SQLAlchemyError as error:
            raise AssetRuntimeConfigurationError("ASSET_DEPENDENCY_UNAVAILABLE") from error

    def frozen_script(
        self, context: TrustedWorkspaceContext, project_id: str, snapshot_id: str
    ) -> tuple[str, int, str]:
        """Resolve the stable M03 ``script-id@version`` snapshot reference.

        The version must still be the document's locked version; a client cannot
        turn a draft into an asset source by naming it in the request.
        """
        if "@" not in snapshot_id:
            raise ValueError("FROZEN_SCRIPT_VERSION_ID_INVALID")
        script_id, number_text = snapshot_id.rsplit("@", 1)
        if not script_id.strip() or not number_text.isdigit() or int(number_text) < 1:
            raise ValueError("FROZEN_SCRIPT_VERSION_ID_INVALID")
        assert self.session_factory is not None
        try:
            with self.session_factory() as session:
                script = session.scalar(
                    select(ScriptRow).where(
                        ScriptRow.workspace_id == context.workspace_id,
                        ScriptRow.project_id == project_id,
                        ScriptRow.script_id == script_id,
                        ScriptRow.locked_version_number == int(number_text),
                    )
                )
                if script is None:
                    raise LookupError("FROZEN_SCRIPT_VERSION_NOT_FOUND")
                version = session.scalar(
                    select(ScriptVersionRow).where(
                        ScriptVersionRow.workspace_id == context.workspace_id,
                        ScriptVersionRow.script_id == script.script_id,
                        ScriptVersionRow.number == int(number_text),
                    )
                )
                if version is None:
                    raise LookupError("FROZEN_SCRIPT_VERSION_NOT_FOUND")
                import hashlib

                return (
                    script.script_id,
                    int(number_text),
                    hashlib.sha256(version.source_content.encode("utf-8")).hexdigest(),
                )
        except SQLAlchemyError as error:
            raise AssetRuntimeConfigurationError("ASSET_DEPENDENCY_UNAVAILABLE") from error

    def frozen_script_source(self, context: TrustedWorkspaceContext, project_id: str, snapshot_id: str) -> str:
        """Return the content of the already-validated, frozen M03 version."""
        if "@" not in snapshot_id:
            raise ValueError("FROZEN_SCRIPT_VERSION_ID_INVALID")
        script_id, number_text = snapshot_id.rsplit("@", 1)
        if not script_id.strip() or not number_text.isdigit() or int(number_text) < 1:
            raise ValueError("FROZEN_SCRIPT_VERSION_ID_INVALID")
        assert self.session_factory is not None
        try:
            with self.session_factory() as session:
                script = session.scalar(
                    select(ScriptRow).where(
                        ScriptRow.workspace_id == context.workspace_id,
                        ScriptRow.project_id == project_id,
                        ScriptRow.script_id == script_id,
                        ScriptRow.locked_version_number == int(number_text),
                    )
                )
                if script is None:
                    raise LookupError("FROZEN_SCRIPT_VERSION_NOT_FOUND")
                version = session.scalar(
                    select(ScriptVersionRow).where(
                        ScriptVersionRow.workspace_id == context.workspace_id,
                        ScriptVersionRow.script_id == script.script_id,
                        ScriptVersionRow.number == int(number_text),
                    )
                )
                if version is None:
                    raise LookupError("FROZEN_SCRIPT_VERSION_NOT_FOUND")
                return version.source_content
        except SQLAlchemyError as error:
            raise AssetRuntimeConfigurationError("ASSET_DEPENDENCY_UNAVAILABLE") from error

    def asset_source_text(
        self, context: TrustedWorkspaceContext, project_id: str, snapshot: FrozenScriptSnapshotRef
    ) -> str:
        if "script.view" not in context.permissions or (snapshot.project_id, snapshot.workspace_id) != (
            project_id,
            context.workspace_id,
        ):
            return ""
        script_id, _, number = snapshot.script_version_id.rpartition("@")
        if not script_id or not number.isascii() or not number.isdigit() or len(number) > 9:
            return ""
        assert self.session_factory is not None
        # An extracted asset stays tied to its original script even if a later revision is frozen.
        with self.session_factory() as session:
            source = session.scalar(
                select(ScriptVersionRow.source_content)
                .join(ScriptRow)
                .where(
                    ScriptRow.workspace_id == context.workspace_id,
                    ScriptRow.project_id == project_id,
                    ScriptVersionRow.script_id == script_id,
                    ScriptVersionRow.number == int(number),
                )
            )
        if source and hashlib.sha256(source.encode("utf-8")).hexdigest() == snapshot.content_sha256:
            return source
        return ""

    def style_details(
        self,
        context: TrustedWorkspaceContext,
        project: str,
        change: tuple[str, str] | None = None,
        design: dict[str, str] | None = None,
    ) -> tuple[str, dict[str, str] | None]:
        if not self.session_factory:
            raise AssetRuntimeConfigurationError("ASSET_RUNTIME_UNAVAILABLE")
        return project_style(self.session_factory, context, project, change=change, design=design)

    def style(self, context: TrustedWorkspaceContext, project: str) -> str:
        return self.style_details(context, project)[0]

    async def image_progress(self, context: TrustedWorkspaceContext, project: str, ids: list[str]) -> dict[str, dict]:
        if self._image_progress is None:
            raise AssetRuntimeConfigurationError("ASSET_GENERATION_OUTPUT_UNAVAILABLE")
        return await self._image_progress(context, project, ids)

    def start_production(self) -> None:
        if self.available and self.orders and not self._workers:
            from server.xingjing_assets_http.production import process_orders

            self._workers = [asyncio.create_task(process_orders(self)) for _ in range(2)]

    async def stop_production(self) -> None:
        for worker in self._workers:
            worker.cancel()
        await asyncio.gather(*self._workers, return_exceptions=True)
        self._workers.clear()

    def close(self) -> None:
        if self._close is not None:
            self._close()
            self._close = None


def create_production_asset_runtime(
    *,
    database_url: str | None = None,
    context_resolver: TrustedContextResolver | None = None,
    generation_submitter: GenerationSubmitter | None = None,
    generation_trace_describer: GenerationTraceDescriber | None = None,
    generation_asset_resolver: GenerationAssetResolver | None = None,
    generation_task_resolver: GenerationTaskResolver | None = None,
    evidence_storage_root: str | None = None,
    image_progress: ImageProgressReader | None = None,
) -> AssetRuntime:
    url = (database_url or os.environ.get("XINGJING_ASSET_DATABASE_URL", "")).strip()
    if not url:
        return AssetRuntime(
            repository=None,
            storyboards=None,
            session_factory=None,
            context_resolver=None,
            generation_submitter=generation_submitter,
            generation_asset_resolver=generation_asset_resolver,
            generation_task_resolver=generation_task_resolver,
            unavailable_code="XINGJING_ASSET_DATABASE_URL_REQUIRED",
        )
    if "+aiosqlite" in url or "+asyncpg" in url:
        return AssetRuntime(
            repository=None,
            storyboards=None,
            session_factory=None,
            context_resolver=None,
            generation_submitter=generation_submitter,
            generation_asset_resolver=generation_asset_resolver,
            generation_task_resolver=generation_task_resolver,
            unavailable_code="XINGJING_ASSET_DATABASE_URL_MUST_BE_SYNC",
        )
    root = (evidence_storage_root or os.environ.get("XINGJING_ASSET_EVIDENCE_ROOT", "")).strip()
    try:
        engine = create_engine(url, pool_pre_ping=True)
        storage = LocalAssetEvidenceStorage(root) if root else None
    except (ModuleNotFoundError, SQLAlchemyError, ValueError) as error:
        raise AssetRuntimeConfigurationError("ASSET_RUNTIME_DEPENDENCY_UNAVAILABLE") from error
    factory: SessionFactory = sessionmaker(engine, expire_on_commit=False)
    return AssetRuntime(
        repository=SqlAlchemyAssetRepository(factory),
        storyboards=SqlAlchemyStoryboardRepository(factory),
        session_factory=factory,
        context_resolver=context_resolver or TrustedWorkspaceContextResolver(PlatformSessionGateway()),
        generation_submitter=generation_submitter,
        generation_trace_describer=generation_trace_describer,
        generation_asset_resolver=generation_asset_resolver,
        generation_task_resolver=generation_task_resolver,
        evidence_storage=storage,
        image_progress=image_progress,
        close=engine.dispose,
    )
