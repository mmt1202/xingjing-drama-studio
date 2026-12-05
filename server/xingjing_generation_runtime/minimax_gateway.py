"""MiniMax H3 adapter using the platform's task, budget and artifact lifecycle."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import re
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import NAMESPACE_URL, uuid4, uuid5

import httpx
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from lib.config.registry import MINIMAX_H3_EXTRA_IMAGE_MINOR, MINIMAX_H3_INCLUDED_IMAGES
from lib.cost_calculator import CostCalculator
from lib.db.models.credential import ProviderCredential
from lib.minimax_shared import extract_minimax_v2_download_url, minimax_v2_video_status
from lib.pricing.strategies import PricingParams
from lib.video_backends.base import VideoGenerationRequest, download_video
from lib.video_backends.minimax import MiniMaxVideoBackend
from server.xingjing_generation import GenerationRequest, GenerationTask, TaskStatus
from server.xingjing_generation.contracts import Failure, compute_request_fingerprint
from server.xingjing_generation.creative_trace import CreativeTrace
from server.xingjing_generation.lifecycle import fail_task, start_task
from server.xingjing_generation.ports import ProviderSubmission
from server.xingjing_generation.shot_operations import shot_model_prompt
from server.xingjing_generation_persistence import ImmutableAuditRecord, VersionConflict
from server.xingjing_generation_persistence.repository import TaskRow
from server.xingjing_model_control.runtime import ModelDefinitionRow, ModelRouteDecision, ModelRouteReservationRow

from .artifact_storage import LocalGenerationArtifactStore
from .input_assets import read_verified_input, validate_input_media
from .minimax_jobs import MiniMaxJobRow
from .provider_gateway import GenerationProviderGatewayError, HttpGenerationProviderGateway

if TYPE_CHECKING:
    from server.xingjing_identity_context import TrustedWorkspaceContext

    from .runtime import GenerationRuntime

logger = logging.getLogger(__name__)
CAPABILITIES = {"video_generation", "text_to_video", "image_to_video", "first_last_video"}
_REFERENCE = re.compile(r"^secret://provider-credential/([1-9][0-9]*)$")
_PARAMETERS = {"duration_ms", "duration_seconds", "resolution", "aspect_ratio", "generate_audio", "negative_prompt"}


class MiniMaxGenerationGateway(HttpGenerationProviderGateway):
    provider_id = "minimax"
    default_model_id = "MiniMax-H3"
    input_contract = "verified-media/v1"

    def __init__(
        self,
        sessions: async_sessionmaker[AsyncSession],
        store: LocalGenerationArtifactStore,
        root: Path,
        grants: Mapping[str, tuple[str, ...]],
        callback_secret: str,
    ) -> None:
        self.sessions, self._artifact_store = sessions, store
        self.root, self.grants = root.resolve(), dict(grants)
        self._callback_secret = callback_secret
        self._worker: asyncio.Task[None] | None = None

    async def _backend(self, workspace: str, reference: str, *, revision: str | None = None):
        match = _REFERENCE.fullmatch(reference)
        if not match or reference not in self.grants.get(workspace, ()):
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_CREDENTIAL_UNAVAILABLE")
        async with self.sessions() as session:
            credential = await session.get(ProviderCredential, int(match.group(1)))
            if (
                not credential
                or credential.provider != self.provider_id
                or not credential.is_active
                or not credential.api_key
            ):
                raise GenerationProviderGatewayError("GENERATION_MINIMAX_CREDENTIAL_UNAVAILABLE")
            updated = credential.updated_at
            current = (updated.replace(tzinfo=UTC) if updated.tzinfo is None else updated.astimezone(UTC)).isoformat()
            if revision is not None and revision != current:
                raise GenerationProviderGatewayError("GENERATION_MINIMAX_CREDENTIAL_CHANGED")
            return MiniMaxVideoBackend(
                api_key=credential.api_key,
                model=self.default_model_id,
                base_url=credential.base_url or "https://api.minimax.cn/v2",
            ), current

    async def ready_catalog(self, workspace: str, records: list[dict[str, object]]) -> set[str]:
        ready: set[str] = set()
        async with self.sessions() as session:
            for record in records:
                if record["providerId"] != self.provider_id or record["providerModelName"] != self.default_model_id:
                    continue
                model = await session.get(ModelDefinitionRow, str(record["registryKey"]))
                if model is None or not model.active:
                    continue
                try:
                    await self._backend(workspace, model.credential_ref or "")
                except GenerationProviderGatewayError:
                    continue
                ready.add(model.registry_key)
        return ready

    def video_request(self, request: GenerationRequest, output: Path, inputs: list[Path]) -> VideoGenerationRequest:
        if request.media_type.value != "video" or request.capability not in CAPABILITIES:
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_PARAMETERS_INVALID")
        params = request.provider_parameters()
        if set(params) - _PARAMETERS:
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_PARAMETERS_INVALID")
        duration_ms = params.get("duration_ms")
        seconds = params.get("duration_seconds", 5)
        if type(seconds) is not int:
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_PARAMETERS_INVALID")
        if duration_ms is not None:
            if (
                type(duration_ms) is not int
                or duration_ms % 1000
                or ("duration_seconds" in params and duration_ms != seconds * 1000)
            ):
                raise GenerationProviderGatewayError("GENERATION_MINIMAX_PARAMETERS_INVALID")
            seconds = duration_ms // 1000
        resolution, ratio = params.get("resolution", "768p"), params.get("aspect_ratio", "9:16")
        sound, negative = params.get("generate_audio", True), params.get("negative_prompt", "")
        if (
            type(seconds) is not int
            or not isinstance(resolution, str)
            or not isinstance(ratio, str)
            or type(sound) is not bool
            or not isinstance(negative, str)
            or ratio not in {"21:9", "16:9", "4:3", "1:1", "3:4", "9:16"}
        ):
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_PARAMETERS_INVALID")
        validate_input_media(request)
        maximum = MiniMaxVideoBackend.video_capabilities_for_model(self.default_model_id).max_reference_images
        if (
            len(request.resolved_input_assets) > maximum
            or any(
                item.media_type != "image" or item.size_bytes > 30 * 1024 * 1024
                for item in request.resolved_input_assets
            )
            or sum(item.size_bytes for item in request.resolved_input_assets) > 45 * 1024 * 1024
            or request.capability == "text_to_video"
            and request.input_asset_ids
        ):
            raise GenerationProviderGatewayError("GENERATION_INPUT_COUNT_INVALID")
        framed = request.capability in {"image_to_video", "first_last_video"}
        return VideoGenerationRequest(
            prompt=shot_model_prompt(request) + (f"\nAvoid: {negative}" if negative else ""),
            output_path=output,
            duration_seconds=seconds,
            resolution=resolution.lower(),
            aspect_ratio="adaptive" if framed else ratio,
            generate_audio=sound,
            start_image=inputs[0] if framed and inputs else None,
            end_image=inputs[1] if request.capability == "first_last_video" and len(inputs) == 2 else None,
            reference_images=inputs if not framed else None,
        )

    def describe_creative_trace(self, request: GenerationRequest, trace: CreativeTrace) -> CreativeTrace:
        video = self.video_request(request, self.root / "preview.mp4", [])
        return {
            **trace,
            "stage": "adapter",
            "effectivePrompt": video.prompt,
            "settings": {
                "duration_seconds": video.duration_seconds,
                "resolution": (video.resolution or "768p").upper(),
                "aspect_ratio": video.aspect_ratio,
                "generate_audio": video.generate_audio,
            },
        }

    async def admission(self, context: TrustedWorkspaceContext, request: GenerationRequest, route: ModelRouteDecision):
        if route.provider_id != self.provider_id or route.model_id != self.default_model_id:
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_PARAMETERS_INVALID")
        backend, revision = await self._backend(context.workspace_id, route.credential_ref or "")
        video = self.video_request(request, self.root / "validation.mp4", [])
        # Validate model output limits without reading or staging user media.
        from lib.config.registry import model_info_for

        info = model_info_for(self.provider_id, self.default_model_id)
        if (
            info is None
            or video.duration_seconds not in info.supported_durations
            or video.resolution not in info.resolutions
            or backend.video_capabilities.max_prompt_chars is not None
            and len(video.prompt) > backend.video_capabilities.max_prompt_chars
        ):
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_PARAMETERS_INVALID")
        amount, currency = CostCalculator().calculate_cost(
            self.provider_id,
            PricingParams(
                call_type="video",
                model=self.default_model_id,
                resolution=video.resolution,
                duration_seconds=video.duration_seconds,
            ),
        )
        minor = int((Decimal(str(amount)) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        minor += max(0, len(request.resolved_input_assets) - MINIMAX_H3_INCLUDED_IMAGES) * MINIMAX_H3_EXTRA_IMAGE_MINOR
        if route.currency != currency or minor > route.estimated_minor:
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_PRICE_UNAVAILABLE")

        async def prepare(session: AsyncSession, task: GenerationTask) -> None:
            session.add(
                MiniMaxJobRow(
                    task_id=task.task_id,
                    workspace_id=context.workspace_id,
                    project_id=request.project_id,
                    request_fingerprint=task.request_fingerprint,
                    model_id=route.model_id,
                    credential_ref=route.credential_ref,
                    credential_revision=revision,
                    status="queued",
                    pricing_version=route.pricing_version,
                    currency=currency,
                    estimated_minor=route.estimated_minor,
                    actual_minor=minor,
                    created_at=task.created_at,
                    updated_at=task.created_at,
                )
            )

        return prepare

    async def submit(
        self, request: GenerationRequest, *, task_id: str, attempt: int, deadline: datetime
    ) -> ProviderSubmission:
        async with self.sessions() as session:
            row = await session.get(MiniMaxJobRow, task_id)
        if row is None or (row.workspace_id, row.project_id) != (request.workspace_id, request.project_id):
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_SUBMISSION_UNKNOWN")
        if row.request_fingerprint != compute_request_fingerprint(request):
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_SUBMISSION_UNKNOWN")
        if row.provider_job_id:
            return ProviderSubmission(provider_job_id=row.provider_job_id, accepted_at=row.updated_at)
        if row.status != "queued":
            raise GenerationProviderGatewayError(row.error_code or "GENERATION_MINIMAX_SUBMISSION_UNKNOWN")
        try:
            backend, _ = await self._backend(row.workspace_id, row.credential_ref, revision=row.credential_revision)
            inputs = []
            for item in request.resolved_input_assets:
                await read_verified_input(self._artifact_store, item)
                inputs.append(self._artifact_store.resolve_object_key(item.object_key))
            video = self.video_request(request, self.root / f"{task_id}.mp4", inputs)
            payload = backend.prepare_payload(video)
        except (ValueError, GenerationProviderGatewayError) as error:
            code = (
                str(error)
                if isinstance(error, GenerationProviderGatewayError)
                else "GENERATION_MINIMAX_PARAMETERS_INVALID"
            )
            async with self.sessions.begin() as session:
                await session.execute(
                    update(MiniMaxJobRow)
                    .where(MiniMaxJobRow.task_id == task_id, MiniMaxJobRow.status == "queued")
                    .values(status="rejected", error_code=code, updated_at=datetime.now(UTC))
                )
            raise GenerationProviderGatewayError(code) from error
        async with self.sessions.begin() as session:
            parent = await session.get(
                TaskRow, (request.workspace_id, request.project_id, task_id), with_for_update=True
            )
            if parent is None or parent.status != TaskStatus.QUEUED.value:
                raise GenerationProviderGatewayError("GENERATION_MINIMAX_SUBMISSION_UNKNOWN")
            reservation = await session.scalar(
                select(ModelRouteReservationRow)
                .where(
                    ModelRouteReservationRow.task_id == task_id,
                    ModelRouteReservationRow.workspace_id == request.workspace_id,
                    ModelRouteReservationRow.project_id == request.project_id,
                )
                .with_for_update()
            )
            if reservation is None or reservation.released_at is not None:
                raise GenerationProviderGatewayError("GENERATION_MINIMAX_SUBMISSION_UNKNOWN")
            if reservation.dispatch_started_at is None:
                reservation.dispatch_started_at = datetime.now(UTC)
            claimed = await session.execute(
                update(MiniMaxJobRow)
                .where(
                    MiniMaxJobRow.task_id == task_id,
                    MiniMaxJobRow.status == "queued",
                )
                .values(status="dispatching", updated_at=datetime.now(UTC))
                .returning(MiniMaxJobRow.task_id)
            )
            if claimed.scalar_one_or_none() is None:
                raise GenerationProviderGatewayError("GENERATION_MINIMAX_SUBMISSION_UNKNOWN")
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(60, connect=10)) as client:
                job_id = await backend.submit_once(client, payload)
        except httpx.HTTPStatusError as error:
            code = {
                401: "AUTH_FAILED",
                402: "BALANCE_INSUFFICIENT",
                403: "AUTH_FAILED",
                422: "CONTENT_REJECTED",
                429: "RATE_LIMITED",
            }.get(error.response.status_code, "PARAMETERS_INVALID")
            definitive = 400 <= error.response.status_code < 500 and error.response.status_code not in {408, 409}
            await self._set(
                task_id,
                status="rejected" if definitive else "unknown",
                error_code=f"GENERATION_MINIMAX_{code}" if definitive else "GENERATION_MINIMAX_SUBMISSION_UNKNOWN",
            )
            raise GenerationProviderGatewayError(
                f"GENERATION_MINIMAX_{code}" if definitive else "GENERATION_MINIMAX_SUBMISSION_UNKNOWN"
            ) from None
        except (httpx.HTTPError, ValueError, RuntimeError):
            await self._set(task_id, status="unknown", error_code="GENERATION_MINIMAX_SUBMISSION_UNKNOWN")
            raise GenerationProviderGatewayError("GENERATION_MINIMAX_SUBMISSION_UNKNOWN") from None
        now = datetime.now(UTC)
        await self._set(task_id, status="accepted", provider_job_id=job_id)
        return ProviderSubmission(provider_job_id=job_id, accepted_at=now)

    async def _set(self, task_id: str, **values) -> None:
        async with self.sessions.begin() as session:
            await session.execute(
                update(MiniMaxJobRow)
                .where(MiniMaxJobRow.task_id == task_id)
                .values(
                    **values,
                    updated_at=datetime.now(UTC),
                )
            )

    async def cancel(self, provider_job_id: str) -> bool:
        async with self.sessions() as session:
            row = await session.scalar(select(MiniMaxJobRow).where(MiniMaxJobRow.provider_job_id == provider_job_id))
        if row is None:
            raise GenerationProviderGatewayError("GENERATION_PROVIDER_CANCELLATION_FAILED")
        backend, _ = await self._backend(row.workspace_id, row.credential_ref, revision=row.credential_revision)
        try:
            async with httpx.AsyncClient(timeout=30) as client:
                # DELETE on a finished job deletes its record. Never issue it without checking the state.
                state = minimax_v2_video_status(await backend.query_task(client, provider_job_id))
                if state == "cancelled":
                    return True
                if state != "queued":
                    return False
                return await backend.cancel_pending_task(client, provider_job_id)
        except httpx.HTTPError:
            return False

    async def start(self, runtime: GenerationRuntime) -> None:
        if self._worker is None:
            self._worker = asyncio.create_task(self._loop(runtime))

    async def close(self) -> None:
        if self._worker:
            self._worker.cancel()
            await asyncio.gather(self._worker, return_exceptions=True)
            self._worker = None

    async def _loop(self, runtime: GenerationRuntime) -> None:
        while True:
            try:
                await self.poll_once(runtime)
            except asyncio.CancelledError:
                raise
            except Exception as error:
                logger.warning("MiniMax reconciliation deferred (%s)", type(error).__name__)
            await asyncio.sleep(10)

    async def poll_once(self, runtime: GenerationRuntime) -> None:
        async with self.sessions() as session:
            rows = (
                await session.execute(
                    select(MiniMaxJobRow, TaskRow.snapshot)
                    .join(
                        TaskRow,
                        (TaskRow.task_id == MiniMaxJobRow.task_id)
                        & (TaskRow.workspace_id == MiniMaxJobRow.workspace_id)
                        & (TaskRow.project_id == MiniMaxJobRow.project_id),
                    )
                    .where(
                        TaskRow.status.in_(["queued", "running", "cancelling"]),
                        MiniMaxJobRow.status.in_(["queued", "accepted", "rejected", "dispatching"]),
                    )
                    .order_by(MiniMaxJobRow.updated_at)
                    .limit(100)
                )
            ).all()
        for row, snapshot in rows:
            try:
                task = GenerationTask.model_validate(snapshot)
                if row.status == "rejected":
                    await self.reject(runtime, task, row.error_code or "GENERATION_MINIMAX_PARAMETERS_INVALID")
                elif row.status == "queued":
                    if row.created_at.replace(tzinfo=UTC) < datetime.now(UTC) - timedelta(seconds=90):
                        await self.submit(task.request, task_id=task.task_id, attempt=1, deadline=task.timeout_at)
                elif row.status == "dispatching":
                    if row.updated_at.replace(tzinfo=UTC) < datetime.now(UTC) - timedelta(minutes=2):
                        await self._set(
                            row.task_id, status="unknown", error_code="GENERATION_MINIMAX_SUBMISSION_UNKNOWN"
                        )
                elif row.provider_job_id:
                    if task.status == TaskStatus.QUEUED:
                        assert runtime.repository is not None
                        task = await runtime.repository.save_provider_submission_accepted(
                            start_task(
                                task,
                                provider_id=self.provider_id,
                                model_id=row.model_id,
                                provider_job_id=row.provider_job_id,
                                at=datetime.now(UTC),
                            ),
                            expected_version=task.version,
                            provider_job_id=row.provider_job_id,
                            at=datetime.now(UTC),
                        )
                    await self._poll_result(runtime, row, task)
            except asyncio.CancelledError:
                raise
            except Exception as error:
                logger.warning("MiniMax task %s reconciliation deferred (%s)", row.task_id, type(error).__name__)

    async def reject(self, runtime: GenerationRuntime, task: GenerationTask, code: str) -> GenerationTask:
        assert runtime.repository is not None
        failed = fail_task(task, failure=Failure(code=code, message=code, retryable=True), at=datetime.now(UTC))
        failed = await runtime.repository.save_with_billing_release(
            failed,
            expected_version=task.version,
            event_id=f"minimax-rejected:{task.task_id}",
        )
        await runtime.repository.append_audit(
            ImmutableAuditRecord(
                audit_id=f"minimax-rejected:{task.task_id}",
                workspace_id=task.request.workspace_id,
                project_id=task.request.project_id,
                task_id=task.task_id,
                request_id=task.task_id,
                actor_id="provider:minimax",
                action="generation.provider_rejected",
                result=code,
                before={},
                after={"status": "failed", "code": code},
                occurred_at=failed.updated_at,
            )
        )
        return failed

    async def _poll_result(self, runtime: GenerationRuntime, row: MiniMaxJobRow, task: GenerationTask) -> None:
        backend, _ = await self._backend(row.workspace_id, row.credential_ref, revision=row.credential_revision)
        async with httpx.AsyncClient(timeout=30) as client:
            result = await backend.query_task(client, row.provider_job_id or "")
        state = minimax_v2_video_status(result)
        if state not in {"succeeded", "failed", "cancelled"}:
            return
        payload: dict[str, object] = {
            "workspaceId": row.workspace_id,
            "projectId": row.project_id,
            "taskId": row.task_id,
            "providerJobId": row.provider_job_id,
            "attempt": task.attempt,
            "eventId": f"minimax:{row.provider_job_id}:{state}",
            "status": state,
            "billing": {
                "currency": row.currency,
                "estimatedMinor": row.estimated_minor,
                "actualMinor": row.actual_minor if state == "succeeded" else 0,
                "pricingVersion": row.pricing_version,
            },
        }
        if state == "succeeded":
            detail = result.get("task", result)
            duration = detail.get("duration")
            requested = self.video_request(task.request, self.root / "validation.mp4", [])
            if type(duration) is not int or duration != requested.duration_seconds:
                raise ValueError("GENERATION_MINIMAX_INVALID_RESULT")
            output = self.root / f"{row.task_id}.mp4"
            self.root.mkdir(parents=True, exist_ok=True)
            if not output.is_file():
                temporary = output.with_suffix(f".{uuid4().hex}.downloading")
                try:
                    await download_video(extract_minimax_v2_download_url(result), temporary)
                    await asyncio.to_thread(temporary.replace, output)
                finally:
                    temporary.unlink(missing_ok=True)
            payload["outputs"] = [
                {
                    "assetId": str(uuid5(NAMESPACE_URL, f"minimax:{row.task_id}")),
                    "sourcePath": str(output),
                    "durationMs": duration * 1000,
                }
            ]
        else:
            if state == "cancelled" and task.status != TaskStatus.CANCELLING:
                payload["status"] = "failed"
            payload.update(
                failureCode="GENERATION_MINIMAX_GENERATION_FAILED"
                if state == "failed"
                else "GENERATION_MINIMAX_CANCELLED",
                failureMessage="GENERATION_MINIMAX_GENERATION_FAILED"
                if state == "failed"
                else "GENERATION_MINIMAX_CANCELLED",
                retryable=True,
            )
        raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
        signature = hmac.new(self._callback_secret.encode(), raw, hashlib.sha256).hexdigest()
        try:
            await runtime.apply_provider_callback(raw_body=raw, signature=signature, payload=payload)
        except VersionConflict:
            return
        await self._set(
            row.task_id,
            status="completed",
            result={"status": state, "usage": result.get("task", result).get("usage", {})},
        )
