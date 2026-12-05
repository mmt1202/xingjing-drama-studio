"""Production composition for M06 generation task reads and guarded control actions.

The runtime deliberately has no fallback queue or in-memory repository. A
provider submission adapter is a separate deployment prerequisite: accepting a
task before such an adapter exists would create a false, permanently queued
generation request.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, cast
from uuid import NAMESPACE_URL, uuid4, uuid5

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from server.xingjing_generation import GenerationRequest, GenerationTask, TaskStatus
from server.xingjing_generation.creative_trace import CreativeTrace
from server.xingjing_generation.lifecycle import (
    CallbackDisposition,
    Failure,
    ProviderCallback,
    cancel_task,
    expire_task,
    mark_cancelled,
    start_task,
)
from server.xingjing_generation_persistence import (
    CostEvidence,
    GeneratedAsset,
    GeneratedCandidateSelection,
    GeneratedCandidateSet,
    ImmutableAuditRecord,
    ModelUsageReport,
    ProviderCallEvidence,
    SqlAlchemyGenerationTaskRepository,
    TaskScopeNotFound,
    VersionConflict,
)
from server.xingjing_generation_persistence.repository import CharacterArtwork
from server.xingjing_identity_context import (
    PlatformSessionGateway,
    TrustedWorkspaceContext,
    TrustedWorkspaceContextResolver,
)
from server.xingjing_model_control import ModelRouteResolver
from server.xingjing_model_control.reservations import ModelRouteAdmission
from server.xingjing_platform_persistence.persistence import ProjectRow

from .artifact_storage import GeneratedArtifactStorageError, LocalGenerationArtifactStore
from .creator_queue import CreatorQueue, has_storyboard_trace
from .higgsfield_gateway import HiggsfieldGenerationGateway
from .input_assets import GenerationInputResolver, validate_input_media
from .minimax_gateway import MiniMaxGenerationGateway
from .native_image.credentials import ExactImageCredentialResolver, NativeImageConfigurationError
from .native_image.executor import NativeImageExecutor
from .provider_callback import GenerationProviderCallbackService, ProviderGeneratedOutput
from .provider_gateway import GenerationProviderGatewayError, HttpGenerationProviderGateway

TrustedContextResolver = Callable[[Request], Awaitable[TrustedWorkspaceContext]]
SessionFactory = async_sessionmaker[AsyncSession]
logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from server.xingjing_generation_recovery.service import GenerationRecoveryService


class GenerationRuntimeUnavailable(RuntimeError):
    def __init__(self, code: str, *, submission_rejected: bool = False) -> None:
        self.code = code
        self.submission_rejected = submission_rejected
        super().__init__(code)


@dataclass(frozen=True)
class GenerationModelDefinition:
    provider_id: str
    model_id: str
    display_name: str
    version: str
    region: str
    media_types: tuple[str, ...]
    capabilities: tuple[str, ...]
    active: bool
    successful_output_minor: int | None = None
    billing_currency: str | None = None
    native_ready: bool = False


@dataclass(frozen=True)
class GenerationModelAvailability:
    provider_id: str | None
    model_id: str | None
    submission_available: bool
    callback_available: bool
    billing_currency: str | None
    estimated_cost_minor: int | None
    pricing_version: str | None
    models: tuple[GenerationModelDefinition, ...] = ()
    input_contract_available: bool = False
    configuration_errors: tuple[str, ...] = ()
    successful_output_minor: int | None = None


@dataclass(frozen=True)
class GenerationBillingPolicy:
    currency: str
    estimated_minor: int
    pricing_version: str
    max_active_tasks: int = 20


class GenerationRuntime:
    """Owns only deployed M06 dependencies; it never synthesizes a provider."""

    def __init__(
        self,
        *,
        repository: SqlAlchemyGenerationTaskRepository | None,
        session_factory: SessionFactory | None,
        context_resolver: TrustedContextResolver | None,
        provider_gateway: HttpGenerationProviderGateway | None = None,
        provider_gateways: tuple[HttpGenerationProviderGateway, ...] = (),
        artifact_store: LocalGenerationArtifactStore | None = None,
        provider_callback_secret: str | None = None,
        provider_project_root: str | None = None,
        billing_policy: GenerationBillingPolicy | None = None,
        billing_callback_secret: str | None = None,
        provider_recovery_secret: str | None = None,
        model_catalog: tuple[GenerationModelDefinition, ...] = (),
        model_route_resolver: ModelRouteResolver | None = None,
        route_admission: ModelRouteAdmission | None = None,
        native_images: NativeImageExecutor | None = None,
        recovery: GenerationRecoveryService | None = None,
        unavailable_code: str | None = None,
        close: Callable[[], Awaitable[None]] | None = None,
    ) -> None:
        self.repository = repository
        self._session_factory = session_factory
        self._context_resolver = context_resolver
        self._provider_gateway = provider_gateway or next(iter(provider_gateways), None)
        self._provider_gateways = {item.provider_id: item for item in provider_gateways}
        if provider_gateway:
            self._provider_gateways[provider_gateway.provider_id] = provider_gateway
        self._artifact_store = artifact_store
        self._provider_callback_secret = provider_callback_secret
        self._provider_project_root = provider_project_root
        self._billing_policy = billing_policy
        self._billing_callback_secret = billing_callback_secret
        self._provider_recovery_secret = provider_recovery_secret
        self._model_catalog = model_catalog
        self._model_route_resolver = model_route_resolver
        self._route_admission = route_admission
        self._native_images = native_images
        self.recovery = recovery
        self._timeout_sweeper: asyncio.Task[None] | None = None
        self.unavailable_code = unavailable_code
        self._close = close

    @property
    def available(self) -> bool:
        return self.unavailable_code is None

    async def trusted_context(self, request: Request) -> TrustedWorkspaceContext:
        if self._context_resolver is None:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE")
        return await self._context_resolver(request)

    async def context_for(self, request: Request, project_id: str, permission: str) -> TrustedWorkspaceContext:
        if self.unavailable_code or self._context_resolver is None:
            raise GenerationRuntimeUnavailable(self.unavailable_code or "GENERATION_RUNTIME_UNAVAILABLE")
        context = await self._context_resolver(request)
        if permission not in context.permissions or (permission.startswith("admin.") and context.role == "API_KEY"):
            raise PermissionError(permission)
        if not await self._project_exists(context, project_id):
            raise LookupError("PROJECT_NOT_FOUND")
        return context

    async def apply_billing_grant(self, *, raw_body: bytes, signature: str) -> dict[str, object]:
        secret = self._billing_callback_secret
        if not secret:
            raise GenerationRuntimeUnavailable("GENERATION_BILLING_CALLBACK_UNAVAILABLE")
        normalized = signature.removeprefix("sha256=").strip().lower()
        expected = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
        if not normalized or not hmac.compare_digest(normalized, expected):
            raise PermissionError("GENERATION_BILLING_CALLBACK_SIGNATURE_INVALID")
        try:
            body = json.loads(raw_body)
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise ValueError("GENERATION_BILLING_CALLBACK_JSON_INVALID") from error
        if not isinstance(body, dict):
            raise ValueError("GENERATION_BILLING_CALLBACK_JSON_INVALID")
        workspace_id = _billing_text(body, "workspaceId")
        tenant_id = _billing_text(body, "tenantId")
        event_id = _billing_text(body, "eventId")
        reference = _billing_text(body, "reference")
        currency = _billing_text(body, "currency").upper()
        amount_minor = body.get("amountMinor")
        if not isinstance(amount_minor, int) or isinstance(amount_minor, bool) or amount_minor <= 0:
            raise ValueError("GENERATION_BILLING_AMOUNT_INVALID")
        if self._session_factory is None:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE")
        async with self._session_factory() as session:
            exists = await session.scalar(
                select(ProjectRow.id)
                .where(
                    ProjectRow.tenant_id == tenant_id,
                    ProjectRow.workspace_id == workspace_id,
                    ProjectRow.deleted_at.is_(None),
                )
                .limit(1)
            )
        if exists is None:
            raise LookupError("WORKSPACE_NOT_FOUND")
        return await self._repository_or_raise().grant_credits(
            workspace_id=workspace_id,
            currency=currency,
            amount_minor=amount_minor,
            event_id=event_id,
            reference=reference,
            at=datetime.now(UTC),
        )

    async def list_tasks(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        *,
        offset: int,
        limit: int,
        status: str | None,
        media_type: str | None,
        capability: str | None,
    ) -> tuple[tuple[GenerationTask, ...], int]:
        return await self._repository_or_raise().list(
            context.workspace_id,
            project_id,
            offset=offset,
            limit=limit,
            status=status,
            media_type=media_type,
            capability=capability,
        )

    def creator_queue(self) -> CreatorQueue:
        if self._session_factory is None:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE")
        return CreatorQueue(self._session_factory, gateway_available=self._provider_gateway is not None)

    def model_availability(self) -> GenerationModelAvailability:
        gateway = self._provider_gateway
        billing = self._billing_policy
        return GenerationModelAvailability(
            provider_id=gateway.provider_id if gateway else None,
            model_id=gateway.default_model_id if gateway else None,
            submission_available=gateway is not None and billing is not None and bool(self._model_catalog),
            callback_available=bool(
                self._provider_callback_secret and self._artifact_store and self._provider_project_root
            ),
            billing_currency=billing.currency if billing else None,
            estimated_cost_minor=billing.estimated_minor if billing else None,
            pricing_version=billing.pricing_version if billing else None,
            models=self._model_catalog,
            input_contract_available=isinstance(gateway, HttpGenerationProviderGateway)
            and gateway.input_contract == "verified-media/v1",
        )

    async def read_model_availability(
        self, context: TrustedWorkspaceContext | None = None
    ) -> GenerationModelAvailability:
        base = self.model_availability()
        if self._model_route_resolver is None:
            return base
        try:
            records = await self._model_route_resolver.catalog()
        except SQLAlchemyError as error:
            raise GenerationRuntimeUnavailable("MODEL_ROUTE_CONTROL_UNAVAILABLE") from error
        definitions: list[GenerationModelDefinition] = []
        for record in records:
            media = tuple(value for value in cast(list[str], record["mediaTypes"]) if value in {"image", "video"})
            if not media:
                continue
            definitions.append(
                GenerationModelDefinition(
                    provider_id=str(record["providerId"]),
                    model_id=str(record["providerModelName"]),
                    display_name=str(record["displayName"]),
                    version=str(record["modelVersion"]),
                    region=str(record["region"]),
                    media_types=media,
                    capabilities=tuple(cast(list[str], record["capabilities"])),
                    active=str(record["providerId"]) in self._provider_gateways,
                    successful_output_minor=cast(dict[str, int | None], record.get("pricing", {})).get(
                        "successfulOutputMinor"
                    ),
                    billing_currency=cast(dict[str, str], record.get("pricing", {})).get("currency"),
                )
            )
        gateway = self._provider_gateway
        native_ready, native_errors = (
            await self._native_images.ready_catalog(context.workspace_id, records)
            if self._native_images and context
            else (set(), ())
        )
        if self._native_images and self._native_images.enabled:
            native_pairs = {
                (str(item["providerId"]), str(item["providerModelName"]))
                for item in records
                if item["registryKey"] in native_ready
            }
            definitions = [
                replace(
                    item,
                    active=True,
                    native_ready=True,
                    media_types=("image",),
                    capabilities=tuple(
                        cap
                        for cap in item.capabilities
                        if cap
                        in {
                            "image_generation",
                            "image_edit",
                            "reference_fusion",
                            "character_turnaround",
                            "character_expressions",
                        }
                    ),
                )
                if (item.provider_id, item.model_id) in native_pairs
                else replace(item, active=item.provider_id in self._provider_gateways)
                for item in definitions
            ]
        for native_gateway in self._provider_gateways.values():
            if not isinstance(native_gateway, (MiniMaxGenerationGateway, HiggsfieldGenerationGateway)):
                continue
            ready = await native_gateway.ready_catalog(context.workspace_id, records) if context else set()
            ready_pairs = {
                (str(record["providerId"]), str(record["providerModelName"]))
                for record in records
                if record["registryKey"] in ready
            }
            definitions = [
                replace(item, active=(item.provider_id, item.model_id) in ready_pairs)
                if item.provider_id == native_gateway.provider_id
                else item
                for item in definitions
            ]
        default = next(
            (
                record
                for record in records
                if gateway
                and record["providerId"] == gateway.provider_id
                and record["providerModelName"] == gateway.default_model_id
            ),
            None,
        )
        if default is None and native_ready:
            default = next((record for record in records if record["registryKey"] in native_ready), None)
        pricing = cast(dict[str, object], default["pricing"]) if default else {}
        return replace(
            base,
            models=tuple(definitions),
            submission_available=bool(
                native_ready
                or gateway
                and self._billing_policy
                and any(item.provider_id == gateway.provider_id for item in definitions)
            ),
            billing_currency=str(pricing["currency"]) if pricing else None,
            estimated_cost_minor=int(cast(int, pricing["estimatedMinor"])) if pricing else None,
            pricing_version=str(pricing["pricingVersion"]) if pricing else None,
            provider_id=str(default["providerId"]) if default else base.provider_id,
            model_id=str(default["providerModelName"]) if default else base.model_id,
            callback_available=base.callback_available or bool(native_ready),
            input_contract_available=base.input_contract_available or bool(native_ready),
            configuration_errors=native_errors,
            successful_output_minor=cast(int | None, pricing.get("successfulOutputMinor")),
        )

    async def creator_services(
        self,
        context: TrustedWorkspaceContext,
        media_type: str,
        capabilities: list[str],
        *,
        project_id: str | None = None,
        model: str | None = None,
    ) -> list[dict[str, object]]:
        from lib import ai_runtime

        availability = await self.read_model_availability(context)
        selected_model = None
        if project_id and ai_runtime.resolve_execution:
            execution = await ai_runtime.resolve_execution(
                media_type, project_id, options={"model": model} if model else {}, preview=True
            )
            selected_model = execution.get("model") if execution else None
        services: list[dict[str, object]] = []
        for capability in capabilities:
            offer: dict[str, object] = {
                "capability": capability,
                "available": False,
                "acceptsReferences": False,
                "canViewBilling": "billing.view" in context.permissions,
                "canManageBilling": {"billing.view", "billing.manage"}.issubset(context.permissions),
            }
            services.append(offer)
            if (
                not availability.submission_available
                or not availability.callback_available
                or not self._model_route_resolver
                or (model is not None and selected_model is None)
            ):
                continue
            try:
                route = await self._model_route_resolver.resolve(
                    tenant_id=context.tenant_id,
                    workspace_id=context.workspace_id,
                    media_type=media_type,
                    capability=capability,
                    requested_provider_id=selected_model["provider"] if selected_model else None,
                    requested_model_id=selected_model["model"] if selected_model else None,
                    parameters={},
                    acquire=False,
                    **(
                        {"queue_native_images": True}
                        if media_type == "image"
                        and self._route_admission
                        and self._native_images
                        and self._native_images.enabled
                        else {}
                    ),
                )
            except (ValueError, LookupError):
                continue
            selected = next(
                (
                    item
                    for item in availability.models
                    if item.active
                    and item.provider_id == route.provider_id
                    and item.model_id == route.model_id
                    and media_type in item.media_types
                    and capability in item.capabilities
                ),
                None,
            )
            if selected is None:
                continue
            native = bool(self._native_images and self._native_images.enabled and self._native_images.supports(route))
            if native and not selected.native_ready:
                continue
            gateway = self.model_availability()
            if not native and not (
                gateway.callback_available
                and self._billing_policy
                and self._provider_gateway
                and route.provider_id in self._provider_gateways
            ):
                continue
            offer.update(
                available=True,
                model=selected.display_name or route.model_id,
                modelId=f"{route.provider_id}/{route.model_id}",
                supportsRegionEdit=native and capability == "image_edit",
                acceptsReferences=native or gateway.input_contract_available,
                estimatedMinor=route.estimated_minor,
                currency=route.currency,
                successfulOutputMinor=route.successful_output_minor if native else None,
            )
            if isinstance(self._provider_gateways.get(route.provider_id), MiniMaxGenerationGateway):
                from lib.config.registry import model_info_for
                from lib.video_backends.minimax import MiniMaxVideoBackend

                info = model_info_for(route.provider_id, route.model_id)
                if info is not None:
                    offer["maxInputs"] = MiniMaxVideoBackend.video_capabilities_for_model(
                        route.model_id
                    ).max_reference_images
                    offer["videoOptions"] = {
                        "durations": info.supported_durations,
                        "resolutions": info.resolutions,
                        "aspectRatios": ["9:16", "16:9", "1:1", "4:3", "3:4", "21:9"],
                        "defaultDuration": 5,
                        "defaultResolution": "768p",
                        "defaultAspectRatio": "9:16",
                        "audioSwitch": "generate_audio" in info.capabilities,
                    }
            elif isinstance(self._provider_gateways.get(route.provider_id), HiggsfieldGenerationGateway):
                from lib.config.registry import model_info_for
                from lib.video_backends.higgsfield import ASPECT_RATIOS, HiggsfieldVideoBackend

                info = model_info_for(route.provider_id, route.model_id)
                if info is not None:
                    offer["maxInputs"] = HiggsfieldVideoBackend.video_capabilities_for_model(
                        route.model_id
                    ).max_reference_images
                    offer["videoOptions"] = {
                        "durations": info.supported_durations,
                        "resolutions": info.resolutions,
                        "aspectRatios": list(ASPECT_RATIOS),
                        "defaultDuration": 5,
                        "defaultResolution": "720p",
                        "defaultAspectRatio": "9:16",
                        "audioSwitch": "generate_audio" in info.capabilities,
                    }
            elif native:
                offer["maxInputs"] = 16
            if capability in {"image_to_video", "video_extend"}:
                offer["maxInputs"] = 1
            if capability == "first_last_video":
                offer["maxInputs"] = 2
        return services

    async def get_task(self, context: TrustedWorkspaceContext, project_id: str, task_id: str) -> GenerationTask:
        task = await self._repository_or_raise().get(context.workspace_id, project_id, task_id)
        if task is None:
            raise TaskScopeNotFound()
        return task

    async def completed_outputs(
        self, context: TrustedWorkspaceContext, project_id: str, task_ids: set[str]
    ) -> dict[str, GenerationTask]:
        return await self._repository_or_raise().completed_outputs(context.workspace_id, project_id, task_ids)

    async def asset_reference_impact(self, context: TrustedWorkspaceContext, project_id: str, asset_id: str):
        from .reference_impact import reference_impact

        if self._session_factory is None:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE")
        async with self._session_factory() as session:
            return await reference_impact(session, context, project_id, asset_id)

    async def is_current_reference_version(
        self, context: TrustedWorkspaceContext, project_id: str, asset_id: str, version_id: str
    ) -> bool:
        from server.xingjing_assets_persistence.repository import AssetRow

        if self._session_factory is None:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE")
        async with self._session_factory() as session:
            asset = await session.get(AssetRow, (context.tenant_id, context.workspace_id, asset_id))
            return bool(asset and asset.owner_project_id == project_id and asset.current_version_id == version_id)

    async def latest_character_image(
        self, context: TrustedWorkspaceContext, project_id: str, asset_id: str
    ) -> GenerationTask | None:
        return await self._repository_or_raise().latest_character_image(context.workspace_id, project_id, asset_id)

    async def character_artworks(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        asset_id: str,
        offset: int,
        limit: int,
        *,
        capability: str | None = None,
    ) -> tuple[list[CharacterArtwork], int]:
        return await self._repository_or_raise().character_artworks(
            context.workspace_id, project_id, asset_id, offset, limit, capability=capability
        )

    async def find_asset_submission(
        self, context: TrustedWorkspaceContext, project_id: str, asset_id: str, source_version_id: str, key: str
    ) -> GenerationTask | None:
        task = await self._repository_or_raise().get_by_idempotency_scope(
            f"{context.workspace_id}:{key}", project_id=project_id
        )
        if task is None:
            return None
        operation = task.request
        if (
            operation.capability not in {"image_generation", "character_turnaround", "character_expressions"}
            or operation.parameters.get("asset_id") != asset_id
            or operation.parameters.get("source_version_id") != source_version_id
        ):
            return None
        return task

    async def import_creator_media(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        upload_id: str,
        *,
        board_id: str = "",
        shot_id: str = "",
        parent_id: str | None = None,
    ) -> GenerationTask:
        from server.xingjing_creative_assistant.references import get_reference, resolve_verified_file
        from server.xingjing_generation.contracts import MediaType

        if self._artifact_store is None:
            raise GenerationRuntimeUnavailable("GENERATION_ARTIFACT_STORAGE_UNAVAILABLE")
        reference = await get_reference(context.workspace_id, project_id, context.actor_id, upload_id)
        if not reference or reference.topic != "shot":
            raise ValueError("GENERATION_INPUT_ASSET_NOT_ACCESSIBLE")
        if parent_id:
            parent, _ = await self.generated_artifact_file(context, project_id, parent_id)
            if parent.media_type != reference.kind:
                raise ValueError("GENERATION_INPUT_MEDIA_TYPE_INVALID")
        source = await asyncio.to_thread(resolve_verified_file, self._artifact_store, reference)
        identity = uuid5(
            NAMESPACE_URL,
            json.dumps([context.workspace_id, project_id, context.actor_id, board_id, shot_id, upload_id, parent_id]),
        ).hex
        task_id, asset_id = f"import-{identity}", f"media-{identity}"
        request = GenerationRequest(
            workspace_id=context.workspace_id,
            project_id=project_id,
            media_type=MediaType(reference.kind),
            capability="media_import",
            prompt=reference.name,
            parameters={
                **({"storyboard_id": board_id, "shot_id": shot_id} if board_id and shot_id else {}),
                "source_upload_id": reference.id,
                "creator_import": {"fileName": reference.name, "actorId": context.actor_id, "sourceId": parent_id},
            },
        )
        existing = await self._repository_or_raise().get(context.workspace_id, project_id, task_id)
        if existing:
            return existing
        stored = await self._artifact_store.import_project_file(
            project_root=source.parent,
            workspace_id=context.workspace_id,
            project_id=project_id,
            task_id=task_id,
            asset_id=asset_id,
            media_type=reference.kind,
            source_path=source,
        )
        if stored.content_sha256 != reference.sha256:
            raise ValueError("GENERATION_INPUT_ASSET_MEDIA_MISMATCH")
        now = datetime.now(UTC)
        task = GenerationTask.create(
            task_id=task_id,
            request=request,
            idempotency_key=task_id,
            created_at=now,
            timeout_at=now + timedelta(seconds=1),
        ).model_copy(update={"status": TaskStatus.SUCCEEDED, "completed_at": now, "output_asset_ids": (asset_id,)})
        asset = GeneratedAsset(
            asset_id,
            context.workspace_id,
            project_id,
            task_id,
            reference.kind,
            stored.object_key,
            stored.content_sha256,
            stored.size_bytes,
            {"mime_type": stored.mime_type, "source": "manual_import"},
            now,
        )
        return await self._repository_or_raise().save_imported_media(task, asset)

    async def generated_assets(
        self, context: TrustedWorkspaceContext, project_id: str, task_id: str
    ) -> tuple[GeneratedAsset, ...]:
        await self.get_task(context, project_id, task_id)
        return await self._repository_or_raise().list_generated_assets(context.workspace_id, project_id, task_id)

    async def generated_artifact_file(
        self, context: TrustedWorkspaceContext, project_id: str, asset_id: str
    ) -> tuple[GeneratedAsset, str]:
        asset = await self._repository_or_raise().get_generated_asset(context.workspace_id, project_id, asset_id)
        if asset is None:
            raise TaskScopeNotFound()
        if self._artifact_store is None:
            raise GenerationRuntimeUnavailable("GENERATION_ARTIFACT_STORAGE_UNAVAILABLE")
        try:
            return asset, str(self._artifact_store.resolve_object_key(asset.object_key))
        except GeneratedArtifactStorageError as error:
            raise GenerationRuntimeUnavailable(str(error)) from error

    async def generated_candidate_selection(
        self, context: TrustedWorkspaceContext, project_id: str, task_id: str
    ) -> GeneratedCandidateSelection | None:
        await self.get_task(context, project_id, task_id)
        return await self._repository_or_raise().get_generated_candidate_selection(
            context.workspace_id, project_id, task_id
        )

    async def cost_evidence(
        self, context: TrustedWorkspaceContext, project_id: str, task_id: str
    ) -> tuple[CostEvidence, ...]:
        await self.get_task(context, project_id, task_id)
        return await self._repository_or_raise().list_cost_evidence(context.workspace_id, project_id, task_id)

    async def billing_for_task(
        self, context: TrustedWorkspaceContext, project_id: str, task_id: str
    ) -> dict[str, object] | None:
        await self.get_task(context, project_id, task_id)
        return await self._repository_or_raise().billing_for_task(context.workspace_id, project_id, task_id)

    async def task_progress(self, context: TrustedWorkspaceContext, project_id: str, task_id: str) -> dict[str, object]:
        task = await self.get_task(context, project_id, task_id)
        progress = await self._repository_or_raise().task_progress(context.workspace_id, project_id, task_id)
        if self._native_images:
            progress["nativeExecution"] = await self._native_images.state(context.workspace_id, project_id, task_id)
        if self._route_admission:
            reservation = await self._route_admission.task_reservation(task)
            if reservation is not None:
                progress["modelReservation"] = {
                    "reserved": reservation.capacity_reserved and reservation.released_at is None,
                    "submissionUnconfirmed": bool(
                        reservation.dispatch_started_at is not None
                        and (
                            (task.status is TaskStatus.QUEUED and not task.provider_job_id)
                            or (task.status is TaskStatus.RUNNING and datetime.now(UTC) >= task.timeout_at)
                        )
                    ),
                    "submittedAt": reservation.dispatch_started_at.isoformat()
                    if reservation.dispatch_started_at
                    else None,
                }
        return progress

    async def generated_candidate_sets(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        *,
        media_type: str | None,
        capability: str | None,
        offset: int,
        limit: int,
    ) -> tuple[tuple[GeneratedCandidateSet, ...], int]:
        return await self._repository_or_raise().list_generated_candidate_sets(
            context.workspace_id,
            project_id,
            media_type=media_type,
            capability=capability,
            offset=offset,
            limit=limit,
        )

    async def model_usage_report(
        self, context: TrustedWorkspaceContext, project_id: str
    ) -> tuple[ModelUsageReport, ...]:
        return await self._repository_or_raise().model_usage_report(context.workspace_id, project_id)

    async def select_generated_candidate(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        task_id: str,
        asset_id: str,
        *,
        expected_version: int,
        idempotency_key: str,
    ) -> GeneratedCandidateSelection:
        previous = await self.generated_candidate_selection(context, project_id, task_id)
        selected = await self._repository_or_raise().select_generated_candidate(
            workspace_id=context.workspace_id,
            project_id=project_id,
            task_id=task_id,
            asset_id=asset_id,
            expected_version=expected_version,
            actor_id=context.actor_id,
            idempotency_key=idempotency_key,
            at=datetime.now(UTC),
        )
        await self._repository_or_raise().append_audit(
            ImmutableAuditRecord(
                audit_id=str(uuid4()),
                workspace_id=context.workspace_id,
                project_id=project_id,
                task_id=task_id,
                request_id=context.request_id or idempotency_key,
                actor_id=context.actor_id,
                action="generation.candidate_selected",
                result="selected",
                before=asdict(previous) if previous else {},
                after=asdict(selected),
                occurred_at=selected.updated_at,
            )
        )
        return selected

    async def cancel_task(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        task_id: str,
        *,
        expected_version: int,
    ) -> GenerationTask:
        current = await self.get_task(context, project_id, task_id)
        if current.status in {TaskStatus.CANCELLED, TaskStatus.CANCELLING}:
            return current
        if current.version != expected_version:
            raise ValueError("GENERATION_TASK_VERSION_CONFLICT")
        if current.status is TaskStatus.QUEUED and self._route_admission:
            reservation = await self._route_admission.task_reservation(current)
            if reservation is not None and reservation.dispatch_started_at is not None:
                raise ValueError("GENERATION_PROVIDER_OUTCOME_UNKNOWN")
        if current.status is TaskStatus.RUNNING:
            if self._native_images and await self._native_images.state(context.workspace_id, project_id, task_id):
                raise GenerationRuntimeUnavailable("GENERATION_NATIVE_CANCELLATION_UNAVAILABLE")
            gateway = self._provider_or_raise(current.resolved_provider_id)
            if not current.provider_job_id:
                raise GenerationRuntimeUnavailable("GENERATION_PROVIDER_JOB_ID_MISSING")
            cancelling = cancel_task(current, at=datetime.now(UTC))
            cancelling = await self._repository_or_raise().save(cancelling, expected_version=current.version)
            await self._repository_or_raise().append_audit(
                ImmutableAuditRecord(
                    audit_id=str(uuid4()),
                    workspace_id=context.workspace_id,
                    project_id=project_id,
                    task_id=cancelling.task_id,
                    request_id=context.request_id or cancelling.task_id,
                    actor_id=context.actor_id,
                    action="generation.cancel_requested",
                    result="provider_cancelling",
                    before=current.model_dump(mode="json"),
                    after=cancelling.model_dump(mode="json"),
                    occurred_at=cancelling.updated_at,
                )
            )
            try:
                confirmed = await gateway.cancel(cancelling.provider_job_id or "")
            except GenerationProviderGatewayError as error:
                raise GenerationRuntimeUnavailable(str(error)) from error
            if confirmed is False:
                return cancelling
            return await self._confirm_cancellation(
                cancelling, actor=context.actor_id, receipt=context.request_id or task_id
            )
        if current.status not in {TaskStatus.QUEUED, TaskStatus.RETRYING}:
            raise ValueError("GENERATION_TASK_NOT_CANCELLABLE")
        updated = cancel_task(current, at=datetime.now(UTC))
        updated = await self._repository_or_raise().save_with_billing_release(
            updated,
            expected_version=current.version,
            event_id=f"cancel:{updated.task_id}:{updated.version}",
        )
        if self._native_images:
            await self._native_images.cancelled(updated)
        if self._route_admission:
            await self._route_admission.release(updated, succeeded=True)
        await self._repository_or_raise().append_audit(
            ImmutableAuditRecord(
                audit_id=str(uuid4()),
                workspace_id=context.workspace_id,
                project_id=project_id,
                task_id=updated.task_id,
                request_id=context.request_id or updated.task_id,
                actor_id=context.actor_id,
                action="generation.cancel_requested",
                result="cancelled",
                before=current.model_dump(mode="json"),
                after=updated.model_dump(mode="json"),
                occurred_at=updated.updated_at,
            )
        )
        return updated

    async def _confirm_cancellation(
        self, task: GenerationTask, *, actor: str, receipt: str, cost: CostEvidence | None = None
    ) -> GenerationTask:
        repository = self._repository_or_raise()
        cancelled = mark_cancelled(task, at=datetime.now(UTC))
        try:
            cancelled = await repository.save_with_billing_release(
                cancelled,
                expected_version=task.version,
                event_id=f"cancel:{task.task_id}:{cancelled.version}",
                cost=cost,
            )
        except VersionConflict:
            latest = await repository.get(task.request.workspace_id, task.request.project_id, task.task_id)
            if latest is not None and latest.status in {
                TaskStatus.CANCELLED,
                TaskStatus.SUCCEEDED,
                TaskStatus.FAILED,
                TaskStatus.TIMEOUT,
            }:
                return latest
            raise
        await self._release_task_route(cancelled, succeeded=True)
        await repository.append_audit(
            ImmutableAuditRecord(
                audit_id=str(uuid4()),
                workspace_id=task.request.workspace_id,
                project_id=task.request.project_id,
                task_id=task.task_id,
                request_id=receipt,
                actor_id=actor,
                action="generation.cancel_confirmed",
                result="cancelled",
                before=task.model_dump(mode="json"),
                after=cancelled.model_dump(mode="json"),
                occurred_at=cancelled.updated_at,
            )
        )
        return cancelled

    async def retry_task(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        task_id: str,
        *,
        idempotency_key: str,
    ) -> GenerationTask:
        previous = await self.get_task(context, project_id, task_id)
        request = GenerationRequest.model_validate(
            {
                **previous.request.model_dump(mode="json"),
                "requested_provider_id": None,
                "requested_model_id": None,
                "parameters": {**previous.request.parameters, "retry_of_task_id": previous.task_id},
            }
        )
        existing = await self._repository_or_raise().get_by_idempotency_scope(
            f"{context.workspace_id}:{idempotency_key}", project_id=project_id
        )
        # A lost response can be replayed even after the original job finishes.
        if existing is None:
            if has_storyboard_trace(previous) or (
                self._session_factory is not None
                and await self.creator_queue().has_storyboard_binding(context, project_id, previous)
            ):
                if "shot.view" not in context.permissions:
                    raise PermissionError("shot.view")
                raise ValueError("GENERATION_SHOT_REVIEW_REQUIRED")
            if previous.status not in {TaskStatus.FAILED, TaskStatus.TIMEOUT, TaskStatus.CANCELLED}:
                if self._session_factory is None or not await self.creator_queue().can_restart(
                    context, project_id, task_id
                ):
                    raise ValueError("GENERATION_TASK_NOT_RETRYABLE")
        retried = await self.submit(
            context, project_id, request, idempotency_key=idempotency_key, verify_persisted_uploads=True
        )
        await self._repository_or_raise().append_audit(
            ImmutableAuditRecord(
                audit_id=str(
                    uuid5(NAMESPACE_URL, f"generation/retry/{context.workspace_id}/{project_id}/{retried.task_id}")
                ),
                workspace_id=context.workspace_id,
                project_id=project_id,
                task_id=retried.task_id,
                request_id=context.request_id or idempotency_key,
                actor_id=context.actor_id,
                action="generation.task_retried",
                result="submitted",
                before=previous.model_dump(mode="json"),
                after=retried.model_dump(mode="json"),
                occurred_at=retried.created_at,
            )
        )
        return retried

    async def resolve_canvas_inputs(self, context: TrustedWorkspaceContext, project_id: str, draft):
        from .free_canvas import canvas_inputs

        if self._session_factory is None:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE")
        return await canvas_inputs(
            draft,
            context,
            project_id,
            self._session_factory,
            GenerationInputResolver(self._session_factory, self._artifact_store),
        )

    async def verify_shot_inputs(
        self, context: TrustedWorkspaceContext, request: GenerationRequest, selections: list[dict[str, str]]
    ) -> GenerationRequest:
        resolved = await self.resolve_generation_inputs(context, request.project_id, request)
        expected_media = "video" if request.capability == "video_extend" else "image"
        if any(item.media_type != expected_media for item in resolved.resolved_input_assets):
            raise ValueError("GENERATION_INPUT_MEDIA_TYPE_INVALID")
        media = {item.asset_id: item for item in resolved.resolved_input_assets}
        if any(
            media[item.get("sourceAssetId", item["id"])].content_sha256 != item["mediaDigest"] for item in selections
        ):
            raise ValueError("GENERATION_INPUT_ASSET_MEDIA_MISMATCH")
        return resolved

    async def shot_image_choice(
        self,
        context: TrustedWorkspaceContext,
        request: GenerationRequest,
        preferred_version: str | None,
        preferred_source: str | None = None,
        *,
        include_options: bool = False,
    ) -> dict[str, object]:
        from .shot_images import shot_image_choice

        if self._session_factory is None:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE")
        try:
            return await shot_image_choice(
                self._session_factory,
                GenerationInputResolver(self._session_factory, self._artifact_store),
                context,
                request,
                preferred_version,
                preferred_source,
                include_options=include_options,
            )
        except SQLAlchemyError as error:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE") from error

    async def describe_creative_trace(
        self,
        context: TrustedWorkspaceContext,
        request: GenerationRequest,
        trace: CreativeTrace,
        *,
        validate_images: bool = False,
    ) -> CreativeTrace:
        """Resolve adapter defaults without admitting a task or reserving capacity."""
        if self._model_route_resolver is None:
            if validate_images:
                raise GenerationRuntimeUnavailable("MODEL_ROUTE_CONTROL_UNAVAILABLE")
            return trace
        from lib import ai_runtime

        provider_id, model_id = request.requested_provider_id, request.requested_model_id
        native_enabled = bool(self._native_images and self._native_images.enabled)
        try:
            if ai_runtime.resolve_execution is not None:
                execution = await ai_runtime.resolve_execution(
                    request.media_type.value, request.project_id, options=request.ai_options, preview=True
                )
                selected = execution.get("model") if execution else None
                if (
                    isinstance(selected, dict)
                    and isinstance(selected.get("provider"), str)
                    and isinstance(selected.get("model"), str)
                ):
                    provider_id, model_id = selected["provider"], selected["model"]
            route = await self._model_route_resolver.resolve(
                tenant_id=context.tenant_id,
                workspace_id=context.workspace_id,
                capability=request.capability,
                media_type=request.media_type.value,
                requested_provider_id=provider_id,
                requested_model_id=model_id,
                parameters=request.provider_parameters(),
                acquire=False,
                queue_native_images=native_enabled and self._route_admission is not None,
            )
            if native_enabled and self._native_images and self._native_images.supports(route):
                if validate_images:
                    await self._native_images.admission(context, request, route)
                actual = self._native_images.describe_creative_trace(request, trace)
                actual["settings"]["model"] = route.model_id
                return actual
            gateway = self._provider_gateways.get(route.provider_id)
            if isinstance(gateway, (MiniMaxGenerationGateway, HiggsfieldGenerationGateway)):
                resolved = (
                    request
                    if validate_images
                    else await self.resolve_generation_inputs(context, request.project_id, request)
                )
                if validate_images:
                    await gateway.admission(context, resolved, route)
                actual = gateway.describe_creative_trace(resolved, trace)
                actual["settings"]["model"] = route.model_id
                return actual
            if validate_images:
                if gateway is None or route.provider_id != gateway.provider_id:
                    raise GenerationRuntimeUnavailable("MODEL_PROVIDER_ADAPTER_UNAVAILABLE")
                gateway.validate_input_contract(request)
            from server.xingjing_generation.shot_operations import shot_model_prompt

            trace["settings"]["model"] = route.model_id
            trace["effectivePrompt"] = shot_model_prompt(request)
        except (
            LookupError,
            ValueError,
            GenerationProviderGatewayError,
            GenerationRuntimeUnavailable,
            SQLAlchemyError,
        ) as error:
            if validate_images:
                raise GenerationRuntimeUnavailable(str(error)) from error
            # Keep the platform input visible if the workspace cannot resolve a provider yet.
            return trace
        return trace

    async def submit(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        request: GenerationRequest,
        *,
        idempotency_key: str,
        expected_quote: tuple[str, int, int | None] | None = None,
        verify_persisted_uploads: bool = False,
    ) -> GenerationTask:
        if request.workspace_id != context.workspace_id or request.project_id != project_id:
            raise ValueError("GENERATION_REQUEST_SCOPE_MISMATCH")
        from lib import ai_runtime

        supplied_options = (
            request.ai_options if request.ai_options is not None else ai_runtime.options_for(request.media_type.value)
        )
        if supplied_options:
            request = request.model_copy(update={"ai_options": supplied_options})
        existing = await self._repository_or_raise().get_by_idempotency_scope(
            f"{context.workspace_id}:{idempotency_key}", project_id=project_id
        )
        if existing is not None:
            if self._session_factory is not None and not await self._project_exists(context, project_id):
                raise TaskScopeNotFound()
            replay = request.model_copy(
                update={
                    "requested_provider_id": request.requested_provider_id or existing.request.requested_provider_id,
                    "requested_model_id": request.requested_model_id or existing.request.requested_model_id,
                    "resolved_input_assets": existing.request.resolved_input_assets,
                    "ai_execution": existing.request.ai_execution,
                }
            )
            if replay != existing.request:
                raise ValueError("IDEMPOTENCY_KEY_REUSED")
            return existing
        if _has_routing_parameter(request.provider_parameters()):
            raise ValueError("INVALID_GENERATION_REQUEST")
        gateway = self._provider_gateway
        native_enabled = bool(self._native_images and self._native_images.enabled)
        if gateway is None and not native_enabled:
            raise GenerationRuntimeUnavailable("GENERATION_PROVIDER_SUBMISSION_UNAVAILABLE", submission_rejected=True)
        if self._session_factory is not None and not await self._project_exists(context, project_id):
            raise LookupError("PROJECT_NOT_FOUND")
        request = await self.resolve_generation_inputs(
            context, project_id, request, verify_persisted_uploads=verify_persisted_uploads
        )
        if ai_runtime.resolve_execution is not None:
            execution = request.ai_execution or await ai_runtime.resolve_execution(
                request.media_type.value, project_id, options=supplied_options, request_key=f"media:{idempotency_key}"
            )
            if execution:
                selected_model = execution["model"]
                if not isinstance(selected_model, dict):
                    raise ValueError("AI_MODEL_UNAVAILABLE")
                request = request.model_copy(
                    update={
                        "ai_execution": execution,
                        "requested_provider_id": selected_model["provider"],
                        "requested_model_id": selected_model["model"],
                    }
                )
        if self._model_route_resolver is None:
            raise GenerationRuntimeUnavailable("MODEL_ROUTE_CONTROL_UNAVAILABLE", submission_rejected=True)
        try:
            route = await self._model_route_resolver.resolve(
                tenant_id=context.tenant_id,
                workspace_id=context.workspace_id,
                capability=request.capability,
                media_type=request.media_type.value,
                requested_provider_id=request.requested_provider_id,
                requested_model_id=request.requested_model_id,
                parameters=request.provider_parameters(),
                acquire=self._route_admission is None,
                **({"queue_native_images": True} if native_enabled and self._route_admission else {}),
            )
        except LookupError as error:
            raise ValueError(str(error)) from error
        native = (
            self._native_images
            if native_enabled and self._native_images and self._native_images.supports(route)
            else None
        )
        gateway = self._provider_gateways.get(route.provider_id)
        if native is None and gateway is None:
            if self._route_admission is None:
                await self._model_route_resolver.release(
                    provider_id=route.provider_id, model_id=route.model_id, succeeded=False
                )
            raise GenerationRuntimeUnavailable("MODEL_PROVIDER_ADAPTER_UNAVAILABLE", submission_rejected=True)
        request = request.model_copy(
            update={"requested_provider_id": route.provider_id, "requested_model_id": route.model_id}
        )
        submission_preparer = None
        try:
            pinned_price = request.ai_execution.get("pricing", {}) if request.ai_execution else {}
            trace = request.parameters.get("canvas_creative_trace") or request.parameters.get(
                "storyboard_creative_trace"
            )
            frozen = trace.get("settings") if isinstance(trace, dict) else None
            if isinstance(frozen, dict) and frozen.get("model") and frozen["model"] != route.model_id:
                raise GenerationRuntimeUnavailable("GENERATION_QUOTE_CHANGED", submission_rejected=True)
            if (
                isinstance(pinned_price, dict)
                and pinned_price.get("pricingVersion")
                and pinned_price["pricingVersion"] != route.pricing_version
            ):
                raise GenerationRuntimeUnavailable("GENERATION_QUOTE_CHANGED", submission_rejected=True)
            if expected_quote is not None and expected_quote != (
                route.currency,
                route.estimated_minor,
                route.successful_output_minor if native else None,
            ):
                raise GenerationRuntimeUnavailable("GENERATION_QUOTE_CHANGED", submission_rejected=True)
            if native:
                submission_preparer = await native.admission(context, request, route)
            else:
                self._billing_policy_or_raise()
                assert gateway is not None
                if request.input_asset_ids:
                    gateway.validate_input_contract(request)
                if isinstance(gateway, (MiniMaxGenerationGateway, HiggsfieldGenerationGateway)):
                    submission_preparer = await gateway.admission(context, request, route)
        except (NativeImageConfigurationError, GenerationProviderGatewayError, GenerationRuntimeUnavailable) as error:
            if self._route_admission is None:
                await self._model_route_resolver.release(
                    provider_id=route.provider_id, model_id=route.model_id, succeeded=False
                )
            raise GenerationRuntimeUnavailable(str(error), submission_rejected=True) from error
        native_preparer = submission_preparer if native else None
        provider_preparer = submission_preparer if not native else None
        admission = self._route_admission
        if admission is not None:

            async def prepare(session: AsyncSession, task: GenerationTask) -> None:
                release_key = f"generation:{task.task_id}"
                if provider_preparer is not None:
                    await provider_preparer(session, task)
                if native_preparer is not None:
                    from .native_image.models import NativeImageExecutionRow

                    await native_preparer(session, task)
                    await session.flush()
                    release_key = await session.scalar(
                        select(NativeImageExecutionRow.execution_id).where(
                            NativeImageExecutionRow.workspace_id == task.request.workspace_id,
                            NativeImageExecutionRow.project_id == task.request.project_id,
                            NativeImageExecutionRow.task_id == task.task_id,
                        )
                    )
                    if not release_key:
                        raise ValueError("MODEL_ROUTE_RESERVATION_TASK_MISMATCH")
                await admission.reserve(
                    session,
                    task,
                    route,
                    tenant_id=context.tenant_id,
                    release_key=release_key,
                    kind="native_image" if native_preparer is not None else "gateway",
                    parameters=task.request.provider_parameters(),
                )

            submission_preparer = prepare
        now = datetime.now(UTC)
        candidate = GenerationTask.create(
            task_id=str(uuid4()),
            request=request,
            idempotency_key=idempotency_key,
            created_at=now,
            timeout_at=now + timedelta(hours=6),
        )
        try:
            created = await self._repository_or_raise().create_with_billing(
                candidate,
                estimated_minor=route.estimated_minor,
                currency=route.currency,
                pricing_version=route.pricing_version,
                max_active_tasks=self._billing_policy.max_active_tasks if self._billing_policy else 20,
                budget_permissions=context.permissions,
                submission_preparer=submission_preparer,
            )
        except LookupError as error:
            if admission is None:
                await self._model_route_resolver.release(
                    provider_id=route.provider_id, model_id=route.model_id, succeeded=False
                )
            raise ValueError(str(error)) from error
        except Exception:
            if admission is None:
                await self._model_route_resolver.release(
                    provider_id=route.provider_id, model_id=route.model_id, succeeded=False
                )
            raise
        if created.task_id != candidate.task_id:
            if admission is None:
                await self._model_route_resolver.release(
                    provider_id=route.provider_id, model_id=route.model_id, succeeded=True
                )
            return created
        if native:
            return created
        assert gateway is not None
        if admission is not None:
            await admission.mark_dispatched(created)
        try:
            submission = await gateway.submit(request, task_id=created.task_id, attempt=1, deadline=created.timeout_at)
        except GenerationProviderGatewayError as error:
            if admission is None:
                await self._model_route_resolver.release(
                    provider_id=route.provider_id, model_id=route.model_id, succeeded=False
                )
            await self._repository_or_raise().mark_provider_submission_failed(
                context.workspace_id,
                project_id,
                created.task_id,
                error=str(error),
                at=datetime.now(UTC),
            )
            await self._repository_or_raise().append_audit(
                ImmutableAuditRecord(
                    audit_id=str(uuid4()),
                    workspace_id=context.workspace_id,
                    project_id=project_id,
                    task_id=created.task_id,
                    request_id=context.request_id or created.task_id,
                    actor_id=context.actor_id,
                    action="generation.provider_submitted",
                    result="deferred_for_recovery",
                    before=created.model_dump(mode="json"),
                    after={"error": str(error)},
                    occurred_at=datetime.now(UTC),
                )
            )
            return created
        started = start_task(
            created,
            provider_id=gateway.provider_id,
            model_id=route.model_id,
            provider_job_id=submission.provider_job_id,
            at=datetime.now(UTC),
        )
        started = await self._repository_or_raise().save_provider_submission_accepted(
            started,
            expected_version=created.version,
            provider_job_id=submission.provider_job_id,
            at=started.updated_at,
        )
        await self._repository_or_raise().append_provider_evidence(
            ProviderCallEvidence(
                evidence_id=str(uuid4()),
                task_id=started.task_id,
                workspace_id=context.workspace_id,
                project_id=project_id,
                provider_id=gateway.provider_id,
                model_id=route.model_id,
                provider_job_id=submission.provider_job_id,
                attempt=started.attempt,
                request_summary={
                    "capability": request.capability,
                    "media_type": request.media_type.value,
                    "inputs": [item.model_dump(mode="json") for item in request.resolved_input_assets],
                },
                response_summary={"accepted_at": submission.accepted_at.isoformat()},
                occurred_at=datetime.now(UTC),
            )
        )
        await self._repository_or_raise().append_audit(
            ImmutableAuditRecord(
                audit_id=str(uuid4()),
                workspace_id=context.workspace_id,
                project_id=project_id,
                task_id=started.task_id,
                request_id=context.request_id or started.task_id,
                actor_id=context.actor_id,
                action="generation.provider_submitted",
                result="accepted",
                before=created.model_dump(mode="json"),
                after=started.model_dump(mode="json"),
                occurred_at=datetime.now(UTC),
            )
        )
        return started

    def _validate_model_request(
        self, request: GenerationRequest, gateway: HttpGenerationProviderGateway
    ) -> GenerationModelDefinition:
        provider_id = request.requested_provider_id or gateway.provider_id
        model_id = request.requested_model_id or gateway.default_model_id
        match = next(
            (
                item
                for item in self._model_catalog
                if item.active and item.provider_id == provider_id and item.model_id == model_id
            ),
            None,
        )
        if match is None:
            raise ValueError("GENERATION_MODEL_NOT_AVAILABLE")
        if request.media_type.value not in match.media_types or request.capability not in match.capabilities:
            raise ValueError("GENERATION_MODEL_CAPABILITY_NOT_SUPPORTED")
        return match

    async def recover_provider_submissions(self, *, secret: str, limit: int = 100) -> dict[str, int]:
        expected = self._provider_recovery_secret
        if not expected or not hmac.compare_digest(secret, expected):
            raise PermissionError("GENERATION_PROVIDER_RECOVERY_FORBIDDEN")
        pending = await self._repository_or_raise().list_pending_provider_submissions(limit=limit)
        accepted = 0
        deferred = 0
        for queued in pending:
            route = None
            submission_persisted = False
            reservation = await self._route_admission.task_reservation(queued) if self._route_admission else None
            try:
                gateway = self._provider_or_raise(queued.request.requested_provider_id)
                if self._model_route_resolver is None:
                    raise GenerationRuntimeUnavailable("MODEL_ROUTE_CONTROL_UNAVAILABLE")
                tenant_id = await self._tenant_for_project(queued.request.workspace_id, queued.request.project_id)
                if queued.request.input_asset_ids and not queued.request.resolved_input_assets:
                    raise GenerationProviderGatewayError("GENERATION_INPUT_ASSET_UNVERIFIED")
                if queued.request.input_asset_ids:
                    gateway.validate_input_contract(queued.request)
                try:
                    await self.resolve_generation_inputs(
                        TrustedWorkspaceContext(
                            tenant_id, queued.request.workspace_id, "provider-recovery", queued.task_id, frozenset(), ""
                        ),
                        queued.request.project_id,
                        queued.request,
                        verify_persisted_uploads=True,
                    )
                except ValueError as error:
                    raise GenerationProviderGatewayError(str(error)) from error
                if reservation is not None and self._route_admission:
                    if queued.request.requested_provider_id != gateway.provider_id:
                        raise GenerationRuntimeUnavailable("MODEL_PROVIDER_ADAPTER_UNAVAILABLE")
                    await self._route_admission.mark_dispatched(queued)
                else:
                    route = await self._model_route_resolver.resolve(
                        tenant_id=tenant_id,
                        workspace_id=queued.request.workspace_id,
                        capability=queued.request.capability,
                        media_type=queued.request.media_type.value,
                        requested_provider_id=queued.request.requested_provider_id,
                        requested_model_id=queued.request.requested_model_id,
                        parameters=queued.request.provider_parameters(),
                        acquire=True,
                    )
                    if route.provider_id != gateway.provider_id:
                        raise GenerationRuntimeUnavailable("MODEL_PROVIDER_ADAPTER_UNAVAILABLE")
                submission = await gateway.submit(
                    queued.request,
                    task_id=queued.task_id,
                    attempt=queued.attempt + 1,
                    deadline=queued.timeout_at,
                )
                started = start_task(
                    queued,
                    provider_id=gateway.provider_id,
                    model_id=queued.request.requested_model_id or gateway.default_model_id,
                    provider_job_id=submission.provider_job_id,
                    at=datetime.now(UTC),
                )
                await self._repository_or_raise().save_provider_submission_accepted(
                    started,
                    expected_version=queued.version,
                    provider_job_id=submission.provider_job_id,
                    at=started.updated_at,
                )
                submission_persisted = True
                await self._repository_or_raise().append_provider_evidence(
                    ProviderCallEvidence(
                        evidence_id=str(uuid4()),
                        task_id=started.task_id,
                        workspace_id=started.request.workspace_id,
                        project_id=started.request.project_id,
                        provider_id=gateway.provider_id,
                        model_id=started.request.requested_model_id or gateway.default_model_id,
                        provider_job_id=submission.provider_job_id,
                        attempt=started.attempt,
                        request_summary={
                            "capability": started.request.capability,
                            "media_type": started.request.media_type.value,
                            "inputs": [item.model_dump(mode="json") for item in started.request.resolved_input_assets],
                        },
                        response_summary={"accepted_at": submission.accepted_at.isoformat(), "recovered": True},
                        occurred_at=datetime.now(UTC),
                    )
                )
                accepted += 1
            except GenerationProviderGatewayError as error:
                if route is not None and self._model_route_resolver is not None:
                    await self._model_route_resolver.release(
                        provider_id=route.provider_id, model_id=route.model_id, succeeded=False
                    )
                await self._repository_or_raise().mark_provider_submission_failed(
                    queued.request.workspace_id,
                    queued.request.project_id,
                    queued.task_id,
                    error=str(error),
                    at=datetime.now(UTC),
                )
                deferred += 1
            except VersionConflict:
                # Another recovery worker already advanced this task.
                if route is not None and self._model_route_resolver is not None:
                    await self._model_route_resolver.release(
                        provider_id=route.provider_id, model_id=route.model_id, succeeded=True
                    )
                continue
            except Exception:
                if not submission_persisted and route is not None and self._model_route_resolver is not None:
                    await self._model_route_resolver.release(
                        provider_id=route.provider_id, model_id=route.model_id, succeeded=False
                    )
                raise
        return {"scanned": len(pending), "accepted": accepted, "deferred": deferred}

    async def apply_provider_callback(
        self,
        *,
        raw_body: bytes,
        signature: str,
        payload: dict[str, object],
    ) -> GenerationTask:
        """Apply a signed provider event and only persist controlled artifacts."""
        secret = self._provider_callback_secret
        if not secret:
            raise GenerationRuntimeUnavailable("GENERATION_PROVIDER_CALLBACK_UNAVAILABLE")
        normalized_signature = signature.removeprefix("sha256=").strip()
        expected_signature = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
        if not normalized_signature or not hmac.compare_digest(normalized_signature, expected_signature):
            raise PermissionError("GENERATION_PROVIDER_CALLBACK_SIGNATURE_INVALID")

        workspace_id = self._callback_string(payload, "workspaceId")
        project_id = self._callback_string(payload, "projectId")
        task_id = self._callback_string(payload, "taskId")
        provider_job_id = self._callback_string(payload, "providerJobId")
        event_id = self._callback_string(payload, "eventId")
        attempt = self._callback_positive_int(payload, "attempt")
        outcome = self._callback_string(payload, "status")
        received_at = datetime.now(UTC)
        current = await self._repository_or_raise().get(workspace_id, project_id, task_id)
        if current is None:
            raise TaskScopeNotFound()
        if (
            current.status is TaskStatus.CANCELLING
            and outcome in {"cancelled", "canceled"}
            and provider_job_id == current.provider_job_id
            and attempt == current.attempt
        ):
            cost = self._callback_cost(
                payload,
                task_id=task_id,
                workspace_id=workspace_id,
                project_id=project_id,
                provider_evidence_id=event_id,
                at=received_at,
            )
            return await self._confirm_cancellation(
                current, actor=f"provider:{current.resolved_provider_id or 'external'}", receipt=event_id, cost=cost
            )
        if (
            event_id in current.processed_callback_event_ids
            or current.status
            in {
                TaskStatus.SUCCEEDED,
                TaskStatus.FAILED,
                TaskStatus.TIMEOUT,
                TaskStatus.CANCELLED,
            }
            or (current.status is TaskStatus.CANCELLING and outcome not in {"succeeded", "failed"})
            or attempt != current.attempt
            or provider_job_id != current.provider_job_id
        ):
            return current

        if outcome == "progress":
            percent = self._callback_nonnegative_int(payload, "progressPercent")
            if percent > 100:
                raise ValueError("GENERATION_PROVIDER_CALLBACK_PROGRESSPERCENT_INVALID")
            message = self._callback_string(payload, "progressMessage")
            raw_eta = payload.get("etaSeconds")
            eta_seconds = None if raw_eta is None else self._callback_nonnegative_int(payload, "etaSeconds")
            await self._repository_or_raise().record_progress(
                workspace_id=workspace_id,
                project_id=project_id,
                task_id=task_id,
                event_id=event_id,
                percent=percent,
                message=message,
                eta_seconds=eta_seconds,
                at=received_at,
            )
            return current

        provider_evidence_id = str(uuid4())
        cost = self._callback_cost(
            payload,
            task_id=task_id,
            workspace_id=workspace_id,
            project_id=project_id,
            provider_evidence_id=provider_evidence_id,
            at=received_at,
        )
        if outcome == "succeeded" and cost is None:
            # 在接触对象存储前完成账务契约校验，避免拒绝回调留下孤儿文件。
            raise ValueError("GENERATION_PROVIDER_CALLBACK_BILLING_REQUIRED")

        outputs: tuple[ProviderGeneratedOutput, ...] = ()
        if outcome == "succeeded":
            outputs = await self._store_callback_outputs(
                payload=payload,
                workspace_id=workspace_id,
                project_id=project_id,
                task=current,
                received_at=received_at,
            )
            callback = ProviderCallback(
                provider_job_id=provider_job_id,
                attempt=attempt,
                event_id=event_id,
                succeeded=True,
                output_asset_ids=tuple(item.asset.asset_id for item in outputs),
            )
        elif outcome == "failed":
            callback = ProviderCallback(
                provider_job_id=provider_job_id,
                attempt=attempt,
                event_id=event_id,
                succeeded=False,
                failure=Failure(
                    code=self._callback_string(payload, "failureCode"),
                    message=self._callback_string(payload, "failureMessage"),
                    retryable=self._callback_bool(payload, "retryable"),
                ),
            )
        else:
            raise ValueError("GENERATION_PROVIDER_CALLBACK_STATUS_INVALID")

        result = await GenerationProviderCallbackService(self._repository_or_raise()).apply(
            workspace_id=workspace_id,
            project_id=project_id,
            task_id=task_id,
            callback=callback,
            outputs=outputs,
            cost=cost,
            billing_event_id=event_id,
            received_at=received_at,
        )
        if result.disposition is CallbackDisposition.APPLIED:
            if current.request.ai_execution:
                from lib import ai_runtime

                if ai_runtime.record_execution:
                    await ai_runtime.record_execution(
                        current.request.ai_execution,
                        status=outcome,
                        call={
                            "provider": current.resolved_provider_id,
                            "model": current.resolved_model_id,
                            "taskId": current.task_id,
                            "status": outcome,
                        },
                    )
            await self._release_task_route(current, succeeded=outcome == "succeeded")
            await self._repository_or_raise().append_provider_evidence(
                ProviderCallEvidence(
                    evidence_id=provider_evidence_id,
                    task_id=task_id,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    provider_id=current.resolved_provider_id or "provider",
                    model_id=current.resolved_model_id or "model",
                    provider_job_id=provider_job_id,
                    attempt=attempt,
                    request_summary={"event_id": event_id},
                    response_summary={"status": outcome, "output_asset_ids": list(callback.output_asset_ids)},
                    occurred_at=received_at,
                )
            )
            await self._repository_or_raise().append_audit(
                ImmutableAuditRecord(
                    audit_id=str(uuid4()),
                    workspace_id=workspace_id,
                    project_id=project_id,
                    task_id=task_id,
                    request_id=event_id,
                    actor_id=f"provider:{current.resolved_provider_id or 'external'}",
                    action="generation.provider_callback",
                    result=outcome,
                    before=current.model_dump(mode="json"),
                    after=result.task.model_dump(mode="json"),
                    occurred_at=received_at,
                )
            )
        return result.task

    async def start(self) -> None:
        if self._native_images:
            await self._native_images.start()
        for gateway in self._provider_gateways.values():
            if isinstance(gateway, (MiniMaxGenerationGateway, HiggsfieldGenerationGateway)):
                await gateway.start(self)
        if self.unavailable_code is None and self._timeout_sweeper is None:
            self._timeout_sweeper = asyncio.create_task(self._timeout_sweeper_loop())

    async def _timeout_sweeper_loop(self) -> None:
        while True:
            try:
                await self.expire_overdue_tasks()
                if self._route_admission:
                    await self._route_admission.reconcile()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - transient provider/database failures retry next sweep
                logger.exception("M06 timeout sweep failed; the next sweep will retry")
            await asyncio.sleep(60)

    async def expire_overdue_tasks(self, *, at: datetime | None = None, limit: int = 100) -> int:
        expired_at = at or datetime.now(UTC)
        tasks = await self._repository_or_raise().list_overdue_tasks(at=expired_at, limit=limit)
        completed = 0
        provider_jobs: list[tuple[HttpGenerationProviderGateway, str]] = []
        for current in tasks:
            if self._route_admission:
                reservation = await self._route_admission.task_reservation(current)
                if reservation is not None and reservation.dispatch_started_at is not None:
                    continue
            if self._native_images and await self._native_images.state(
                current.request.workspace_id, current.request.project_id, current.task_id
            ):
                continue
            expired = expire_task(current, at=expired_at)
            try:
                await self._repository_or_raise().save_with_billing_release(
                    expired,
                    expected_version=current.version,
                    event_id=f"timeout:{current.task_id}:{current.version}",
                )
            except VersionConflict:
                continue
            selected_gateway = self._provider_gateways.get(current.resolved_provider_id or "")
            if current.provider_job_id and selected_gateway:
                provider_jobs.append((selected_gateway, current.provider_job_id))
            await self._release_task_route(current, succeeded=False)
            await self._repository_or_raise().append_audit(
                ImmutableAuditRecord(
                    audit_id=str(uuid4()),
                    workspace_id=current.request.workspace_id,
                    project_id=current.request.project_id,
                    task_id=current.task_id,
                    request_id=f"timeout:{current.task_id}:{current.version}",
                    actor_id="generation-timeout-sweeper",
                    action="generation.task_timed_out",
                    result="timeout",
                    before=current.model_dump(mode="json"),
                    after=expired.model_dump(mode="json"),
                    occurred_at=expired_at,
                )
            )
            completed += 1
        if provider_jobs and self._provider_gateway is not None:
            results = await asyncio.gather(
                *(selected_gateway.cancel(job_id) for selected_gateway, job_id in provider_jobs),
                return_exceptions=True,
            )
            for (_, job_id), result in zip(provider_jobs, results, strict=True):
                if isinstance(result, Exception):
                    logger.warning("M06 provider cancellation failed after timeout: job_id=%s error=%s", job_id, result)
        return completed

    async def _release_task_route(self, task: GenerationTask, *, succeeded: bool) -> None:
        if self._route_admission and await self._route_admission.release(task, succeeded=succeeded):
            return
        if self._model_route_resolver and task.resolved_provider_id and task.resolved_model_id:
            await self._model_route_resolver.release(
                provider_id=task.resolved_provider_id, model_id=task.resolved_model_id, succeeded=succeeded
            )

    async def close(self) -> None:
        if self._native_images:
            await self._native_images.close()
        for gateway in self._provider_gateways.values():
            if isinstance(gateway, (MiniMaxGenerationGateway, HiggsfieldGenerationGateway)):
                await gateway.close()
        if self._timeout_sweeper is not None:
            self._timeout_sweeper.cancel()
            with suppress(asyncio.CancelledError):
                await self._timeout_sweeper
            self._timeout_sweeper = None
        if self._close is not None:
            close = self._close
            self._close = None
            await close()

    def _repository_or_raise(self) -> SqlAlchemyGenerationTaskRepository:
        if self.unavailable_code or self.repository is None:
            raise GenerationRuntimeUnavailable(self.unavailable_code or "GENERATION_RUNTIME_UNAVAILABLE")
        return self.repository

    def _provider_or_raise(self, provider_id: str | None = None) -> HttpGenerationProviderGateway:
        gateway = self._provider_gateways.get(provider_id) if provider_id else self._provider_gateway
        if gateway is None:
            raise GenerationRuntimeUnavailable("GENERATION_PROVIDER_SUBMISSION_UNAVAILABLE")
        return gateway

    def _billing_policy_or_raise(self) -> GenerationBillingPolicy:
        if self._billing_policy is None:
            raise GenerationRuntimeUnavailable("GENERATION_BILLING_POLICY_UNAVAILABLE")
        return self._billing_policy

    async def _store_callback_outputs(
        self,
        *,
        payload: dict[str, object],
        workspace_id: str,
        project_id: str,
        task: GenerationTask,
        received_at: datetime,
    ) -> tuple[ProviderGeneratedOutput, ...]:
        if self._artifact_store is None or not self._provider_project_root:
            raise GenerationRuntimeUnavailable("GENERATION_ARTIFACT_STORAGE_UNAVAILABLE")
        raw_outputs = payload.get("outputs")
        if not isinstance(raw_outputs, list) or not raw_outputs:
            raise ValueError("GENERATION_PROVIDER_CALLBACK_OUTPUTS_REQUIRED")
        results: list[ProviderGeneratedOutput] = []
        seen_asset_ids: set[str] = set()
        for raw_output in raw_outputs:
            if not isinstance(raw_output, dict):
                raise ValueError("GENERATION_PROVIDER_CALLBACK_OUTPUT_INVALID")
            asset_id = self._callback_string(raw_output, "assetId")
            source_path = self._callback_string(raw_output, "sourcePath")
            duration_ms = (
                self._callback_positive_int(raw_output, "durationMs")
                if task.request.media_type.value == "video"
                else None
            )
            if asset_id in seen_asset_ids:
                raise ValueError("GENERATION_PROVIDER_CALLBACK_OUTPUT_DUPLICATE")
            seen_asset_ids.add(asset_id)
            try:
                stored = await self._artifact_store.import_project_file(
                    project_root=self._provider_project_root,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    task_id=task.task_id,
                    asset_id=asset_id,
                    media_type=task.request.media_type.value,
                    source_path=source_path,
                )
            except GeneratedArtifactStorageError as error:
                raise ValueError(str(error)) from error
            results.append(
                ProviderGeneratedOutput(
                    asset=GeneratedAsset(
                        asset_id=asset_id,
                        workspace_id=workspace_id,
                        project_id=project_id,
                        task_id=task.task_id,
                        media_type=stored.media_type,
                        object_key=stored.object_key,
                        content_sha256=stored.content_sha256,
                        size_bytes=stored.size_bytes,
                        metadata={
                            "mime_type": stored.mime_type,
                            "source": "provider_callback",
                            **({"duration_ms": duration_ms} if duration_ms is not None else {}),
                        },
                        created_at=received_at,
                    )
                )
            )
        return tuple(results)

    @staticmethod
    def _callback_string(payload: dict[str, object], key: str) -> str:
        value = payload.get(key)
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"GENERATION_PROVIDER_CALLBACK_{key.upper()}_REQUIRED")
        return value.strip()

    @staticmethod
    def _callback_positive_int(payload: dict[str, object], key: str) -> int:
        value = payload.get(key)
        if not isinstance(value, int) or isinstance(value, bool) or value < 1:
            raise ValueError(f"GENERATION_PROVIDER_CALLBACK_{key.upper()}_INVALID")
        return value

    @staticmethod
    def _callback_nonnegative_int(payload: dict[str, object], key: str) -> int:
        value = payload.get(key)
        if not isinstance(value, int) or isinstance(value, bool) or value < 0:
            raise ValueError(f"GENERATION_PROVIDER_CALLBACK_{key.upper()}_INVALID")
        return value

    @staticmethod
    def _callback_bool(payload: dict[str, object], key: str) -> bool:
        value = payload.get(key)
        if not isinstance(value, bool):
            raise ValueError(f"GENERATION_PROVIDER_CALLBACK_{key.upper()}_REQUIRED")
        return value

    @staticmethod
    def _callback_cost(
        payload: dict[str, object],
        *,
        task_id: str,
        workspace_id: str,
        project_id: str,
        provider_evidence_id: str,
        at: datetime,
    ) -> CostEvidence | None:
        raw = payload.get("billing")
        if raw is None:
            return None
        if not isinstance(raw, dict):
            raise ValueError("GENERATION_PROVIDER_CALLBACK_BILLING_INVALID")
        currency = raw.get("currency")
        estimated = raw.get("estimatedMinor")
        actual = raw.get("actualMinor")
        pricing_version = raw.get("pricingVersion")
        if (
            not isinstance(currency, str)
            or not currency.strip()
            or not isinstance(pricing_version, str)
            or not pricing_version.strip()
            or not isinstance(estimated, int)
            or isinstance(estimated, bool)
            or estimated < 0
            or not isinstance(actual, int)
            or isinstance(actual, bool)
            or actual < 0
        ):
            raise ValueError("GENERATION_PROVIDER_CALLBACK_BILLING_INVALID")
        return CostEvidence(
            evidence_id=str(uuid4()),
            task_id=task_id,
            workspace_id=workspace_id,
            project_id=project_id,
            provider_call_evidence_id=provider_evidence_id,
            currency=currency.strip().upper(),
            estimated_minor=estimated,
            actual_minor=actual,
            pricing_version=pricing_version.strip(),
            recorded_at=at,
        )

    async def _project_exists(self, context: TrustedWorkspaceContext, project_id: str) -> bool:
        if self._session_factory is None:
            raise GenerationRuntimeUnavailable(self.unavailable_code or "GENERATION_RUNTIME_UNAVAILABLE")
        try:
            async with self._session_factory() as session:
                return (
                    await session.scalar(
                        select(ProjectRow.id).where(
                            ProjectRow.id == project_id,
                            ProjectRow.tenant_id == context.tenant_id,
                            ProjectRow.workspace_id == context.workspace_id,
                            ProjectRow.deleted_at.is_(None),
                            ProjectRow.setup_state == "ready",
                        )
                    )
                ) is not None
        except SQLAlchemyError as error:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE") from error

    async def _tenant_for_project(self, workspace_id: str, project_id: str) -> str:
        if self._session_factory is None:
            raise GenerationRuntimeUnavailable(self.unavailable_code or "GENERATION_RUNTIME_UNAVAILABLE")
        try:
            async with self._session_factory() as session:
                tenant_id = await session.scalar(
                    select(ProjectRow.tenant_id).where(
                        ProjectRow.id == project_id,
                        ProjectRow.workspace_id == workspace_id,
                        ProjectRow.deleted_at.is_(None),
                    )
                )
        except SQLAlchemyError as error:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE") from error
        if tenant_id is None:
            raise TaskScopeNotFound()
        return str(tenant_id)

    async def resolve_generation_inputs(
        self,
        context: TrustedWorkspaceContext,
        project_id: str,
        request: GenerationRequest,
        *,
        verify_persisted_uploads: bool = False,
    ) -> GenerationRequest:
        if not request.input_asset_ids:
            validate_input_media(request)
            return request
        if self._session_factory is None:
            raise GenerationRuntimeUnavailable(self.unavailable_code or "GENERATION_RUNTIME_UNAVAILABLE")
        try:
            return await GenerationInputResolver(self._session_factory, self._artifact_store).resolve(
                context, project_id, request, verify_persisted_uploads=verify_persisted_uploads
            )
        except SQLAlchemyError as error:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE") from error


def create_production_generation_runtime(
    *,
    database_url: str | None = None,
    context_resolver: TrustedContextResolver | None = None,
) -> GenerationRuntime:
    """Create the M06 read/control composition over already-migrated tables."""
    url = (database_url or os.environ.get("XINGJING_GENERATION_DATABASE_URL", "")).strip()
    if not url:
        return _unavailable_runtime("XINGJING_GENERATION_DATABASE_URL_REQUIRED")
    if "+asyncpg" not in url and "+aiosqlite" not in url:
        return _unavailable_runtime("XINGJING_GENERATION_DATABASE_URL_MUST_BE_ASYNC")
    try:
        engine = create_async_engine(url, pool_pre_ping=True)
    except (SQLAlchemyError, ValueError, ModuleNotFoundError):
        return _unavailable_runtime("GENERATION_RUNTIME_DEPENDENCY_UNAVAILABLE")
    model_url = os.environ.get("XINGJING_MODEL_DATABASE_URL", "").strip() or url
    if model_url != url:
        return _unavailable_runtime("GENERATION_MODEL_SHARED_DATABASE_REQUIRED")
    if "+asyncpg" not in model_url and "+aiosqlite" not in model_url:
        return _unavailable_runtime("XINGJING_MODEL_DATABASE_URL_MUST_BE_ASYNC")
    try:
        model_engine = engine if model_url == url else create_async_engine(model_url, pool_pre_ping=True)
    except (SQLAlchemyError, ValueError, ModuleNotFoundError):
        return _unavailable_runtime("MODEL_ROUTE_CONTROL_UNAVAILABLE")
    factory: SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    model_factory = async_sessionmaker(model_engine, expire_on_commit=False)

    async def close_engines() -> None:
        await engine.dispose()
        if model_engine is not engine:
            await model_engine.dispose()

    artifact_root = os.environ.get("XINGJING_M06_ARTIFACT_ROOT", "").strip()
    artifact_store = LocalGenerationArtifactStore(artifact_root) if artifact_root else None
    provider_gateway = _provider_from_environment(artifact_store)
    provider_project_root = os.environ.get("XINGJING_M06_PROVIDER_PROJECT_ROOT", "").strip()
    callback_secret = os.environ.get("XINGJING_M06_PROVIDER_CALLBACK_SECRET", "").strip()
    billing_callback_secret = os.environ.get("XINGJING_M06_BILLING_CALLBACK_SECRET", "").strip()
    provider_recovery_secret = os.environ.get("XINGJING_M06_PROVIDER_RECOVERY_SECRET", "").strip()
    if callback_secret and len(callback_secret) < 32:
        return _unavailable_runtime("XINGJING_M06_PROVIDER_CALLBACK_SECRET_MINIMUM_32_REQUIRED")
    if billing_callback_secret and len(billing_callback_secret) < 32:
        return _unavailable_runtime("XINGJING_M06_BILLING_CALLBACK_SECRET_MINIMUM_32_REQUIRED")
    if provider_recovery_secret and len(provider_recovery_secret) < 32:
        return _unavailable_runtime("XINGJING_M06_PROVIDER_RECOVERY_SECRET_MINIMUM_32_REQUIRED")
    billing_policy = _billing_policy_from_environment()
    from server.xingjing_budget import BudgetAdmissionService

    routes = ModelRouteResolver(model_factory)
    admission = ModelRouteAdmission(factory, routes)
    repository = SqlAlchemyGenerationTaskRepository(
        factory, budget_guard=BudgetAdmissionService(), release_guard=admission.guard_billing_release
    )
    native_video_gateways: list[HttpGenerationProviderGateway] = []
    enabled_video_gateways = [
        adapter
        for flag, adapter in (
            ("XINGJING_M06_MINIMAX_ENABLED", MiniMaxGenerationGateway),
            ("XINGJING_M06_HIGGSFIELD_ENABLED", HiggsfieldGenerationGateway),
        )
        if os.environ.get(flag, "").strip().lower() == "true"
    ]
    if enabled_video_gateways:
        if provider_gateway and provider_gateway.provider_id in {
            adapter.provider_id for adapter in enabled_video_gateways
        }:
            return _unavailable_runtime("GENERATION_MINIMAX_GATEWAY_CONFLICT")
        if artifact_store is None or not provider_project_root or not callback_secret:
            return _unavailable_runtime("GENERATION_ARTIFACT_STORAGE_UNAVAILABLE")
        from lib.db.engine import get_database_url

        if get_database_url() != url:
            return _unavailable_runtime("GENERATION_NATIVE_SHARED_DATABASE_REQUIRED")
        try:
            grants = ExactImageCredentialResolver.parse_grants(
                os.environ.get("XINGJING_M06_NATIVE_CREDENTIAL_GRANTS", "")
            )
        except NativeImageConfigurationError as error:
            return _unavailable_runtime(str(error))
        native_video_gateways = [
            adapter(factory, artifact_store, Path(provider_project_root), grants, callback_secret)
            for adapter in enabled_video_gateways
        ]
    native_images = None
    if artifact_store is not None:
        native_enabled = os.environ.get("XINGJING_M06_NATIVE_IMAGE_ENABLED", "").strip().lower() == "true"
        if native_enabled:
            from lib.db.engine import get_database_url

            if model_url != url or get_database_url() != url:
                return _unavailable_runtime("GENERATION_NATIVE_SHARED_DATABASE_REQUIRED")
        try:
            grants = ExactImageCredentialResolver.parse_grants(
                os.environ.get("XINGJING_M06_NATIVE_CREDENTIAL_GRANTS", "") if native_enabled else "{}"
            )
        except NativeImageConfigurationError as error:
            return _unavailable_runtime(str(error))
        native_images = NativeImageExecutor(
            factory,
            repository,
            ExactImageCredentialResolver(factory, grants),
            artifact_store,
            Path(
                os.environ.get("XINGJING_M06_NATIVE_IMAGE_ROOT", "").strip()
                or str(Path(artifact_root).parent / "native-images")
            ),
            routes,
            enabled=native_enabled,
        )
    from server.xingjing_generation_recovery.service import GenerationRecoveryService

    recovery = GenerationRecoveryService(
        factory,
        repository,
        routes,
        store=artifact_store,
        provider_root=Path(provider_project_root) if provider_project_root else None,
        native_root=native_images.root if native_images else None,
        receipt_secret=callback_secret or None,
    )
    return GenerationRuntime(
        repository=repository,
        session_factory=factory,
        context_resolver=context_resolver or TrustedWorkspaceContextResolver(PlatformSessionGateway()),
        provider_gateway=provider_gateway,
        provider_gateways=tuple(native_video_gateways),
        artifact_store=artifact_store,
        provider_callback_secret=callback_secret or None,
        provider_project_root=provider_project_root or None,
        billing_policy=billing_policy,
        billing_callback_secret=billing_callback_secret or None,
        provider_recovery_secret=provider_recovery_secret or None,
        model_route_resolver=routes,
        route_admission=admission,
        native_images=native_images,
        recovery=recovery,
        close=close_engines,
    )


def _unavailable_runtime(code: str) -> GenerationRuntime:
    return GenerationRuntime(
        repository=None,
        session_factory=None,
        context_resolver=None,
        unavailable_code=code,
    )


def _has_routing_parameter(value: object) -> bool:
    if isinstance(value, dict):
        reserved = {
            "model",
            "modelid",
            "modelkey",
            "requestedmodelid",
            "provider",
            "providerid",
            "requestedproviderid",
            "backend",
            "modelstrategy",
            "routingpolicy",
        }
        return any(
            str(key).replace("_", "").lower() in reserved or _has_routing_parameter(child)
            for key, child in value.items()
        )
    if isinstance(value, list):
        return any(_has_routing_parameter(child) for child in value)
    return False


def _provider_from_environment(
    artifact_store: LocalGenerationArtifactStore | None = None,
) -> HttpGenerationProviderGateway | None:
    values = {
        "provider_id": os.environ.get("XINGJING_M06_PROVIDER_ID", "").strip(),
        "default_model_id": os.environ.get("XINGJING_M06_PROVIDER_MODEL_ID", "").strip(),
        "submit_url": os.environ.get("XINGJING_M06_PROVIDER_SUBMIT_URL", "").strip(),
        "cancel_url_template": os.environ.get("XINGJING_M06_PROVIDER_CANCEL_URL", "").strip(),
        "bearer_token": os.environ.get("XINGJING_M06_PROVIDER_TOKEN", "").strip(),
    }
    if not any(values.values()):
        return None
    try:
        return HttpGenerationProviderGateway(
            **values,
            artifact_store=artifact_store,
            input_contract=os.environ.get("XINGJING_M06_PROVIDER_INPUT_CONTRACT", "").strip() or None,
        )
    except ValueError:
        # A partial deployment must keep the application available and fail
        # closed at generation submission instead of breaking application boot.
        return None


def _billing_policy_from_environment() -> GenerationBillingPolicy | None:
    raw_amount = os.environ.get("XINGJING_M06_ESTIMATED_COST_MINOR", "").strip()
    currency = os.environ.get("XINGJING_M06_BILLING_CURRENCY", "").strip().upper()
    pricing_version = os.environ.get("XINGJING_M06_PRICING_VERSION", "").strip()
    raw_max_active = os.environ.get("XINGJING_M06_MAX_ACTIVE_TASKS", "").strip()
    if not any((raw_amount, currency, pricing_version, raw_max_active)):
        return None
    if (
        not raw_amount.isdigit()
        or int(raw_amount) < 1
        or len(currency) != 3
        or not pricing_version
        or not raw_max_active.isdigit()
        or int(raw_max_active) < 1
    ):
        return None
    return GenerationBillingPolicy(
        currency=currency,
        estimated_minor=int(raw_amount),
        pricing_version=pricing_version,
        max_active_tasks=int(raw_max_active),
    )


def _model_catalog_from_environment() -> tuple[GenerationModelDefinition, ...]:
    raw = os.environ.get("XINGJING_M06_MODEL_CATALOG_JSON", "").strip()
    if not raw:
        return ()
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ValueError("XINGJING_M06_MODEL_CATALOG_JSON_INVALID") from error
    if not isinstance(payload, list) or not payload:
        raise ValueError("XINGJING_M06_MODEL_CATALOG_JSON_INVALID")
    result: list[GenerationModelDefinition] = []
    for item in payload:
        if not isinstance(item, dict):
            raise ValueError("XINGJING_M06_MODEL_CATALOG_JSON_INVALID")
        media_types = item.get("mediaTypes")
        capabilities = item.get("capabilities")
        if not isinstance(media_types, list) or not isinstance(capabilities, list):
            raise ValueError("XINGJING_M06_MODEL_CATALOG_JSON_INVALID")
        if not all(isinstance(value, str) for value in (*media_types, *capabilities)):
            raise ValueError("XINGJING_M06_MODEL_CATALOG_JSON_INVALID")
        try:
            definition = GenerationModelDefinition(
                provider_id=str(item["providerId"]).strip(),
                model_id=str(item["modelId"]).strip(),
                display_name=str(item["displayName"]).strip(),
                version=str(item["version"]).strip(),
                region=str(item["region"]).strip(),
                media_types=tuple(value.strip() for value in media_types),
                capabilities=tuple(value.strip() for value in capabilities),
                active=bool(item.get("active", True)),
            )
        except (KeyError, TypeError) as error:
            raise ValueError("XINGJING_M06_MODEL_CATALOG_JSON_INVALID") from error
        if (
            not all(
                (
                    definition.provider_id,
                    definition.model_id,
                    definition.display_name,
                    definition.version,
                    definition.region,
                )
            )
            or not definition.media_types
            or not definition.capabilities
            or not set(definition.media_types) <= {"image", "video"}
        ):
            raise ValueError("XINGJING_M06_MODEL_CATALOG_JSON_INVALID")
        result.append(definition)
    if len({(item.provider_id, item.model_id) for item in result}) != len(result):
        raise ValueError("XINGJING_M06_MODEL_CATALOG_DUPLICATE")
    return tuple(result)


def _billing_text(body: dict[str, object], field: str) -> str:
    value = body.get(field)
    if not isinstance(value, str) or not value.strip() or len(value) > 256:
        raise ValueError(f"GENERATION_BILLING_{field.upper()}_INVALID")
    return value.strip()
