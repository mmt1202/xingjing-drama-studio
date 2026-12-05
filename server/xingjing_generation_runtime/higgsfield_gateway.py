"""Higgsfield adapter using the platform's task, budget and artifact lifecycle."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import NAMESPACE_URL, uuid4, uuid5

import httpx
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from lib.cost_calculator import CostCalculator
from lib.db.models.credential import ProviderCredential
from lib.pricing.strategies import PricingParams
from lib.video_backends.base import VideoGenerationRequest, download_video
from lib.video_backends.higgsfield import ASPECT_RATIOS, BASE_URL, MODELS, HiggsfieldVideoBackend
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
from .higgsfield_jobs import HiggsfieldJobRow
from .input_assets import read_verified_input, validate_input_media
from .provider_gateway import GenerationProviderGatewayError, HttpGenerationProviderGateway

if TYPE_CHECKING:
    from server.xingjing_identity_context import TrustedWorkspaceContext

    from .runtime import GenerationRuntime

logger = logging.getLogger(__name__)
CAPABILITIES = {"video_generation", "text_to_video", "image_to_video", "first_last_video"}
_REFERENCE = re.compile(r"^secret://provider-credential/([1-9][0-9]*)$")
_PARAMETERS = {"duration_ms", "duration_seconds", "resolution", "aspect_ratio", "generate_audio", "negative_prompt"}


class HiggsfieldGenerationGateway(HttpGenerationProviderGateway):
    provider_id = "higgsfield"
    default_model_id = MODELS[0]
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

    async def _backend(self, workspace: str, reference: str, *, revision: str | None = None, model: str | None = None):
        match = _REFERENCE.fullmatch(reference)
        if not match or reference not in self.grants.get(workspace, ()):
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_CREDENTIAL_UNAVAILABLE")
        async with self.sessions() as session:
            credential = await session.get(ProviderCredential, int(match.group(1)))
            if (
                not credential
                or credential.provider != self.provider_id
                or not credential.is_active
                or not credential.api_key
            ):
                raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_CREDENTIAL_UNAVAILABLE")
            updated = credential.updated_at
            current = (updated.replace(tzinfo=UTC) if updated.tzinfo is None else updated.astimezone(UTC)).isoformat()
            if revision is not None and revision != current:
                raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_CREDENTIAL_CHANGED")
            try:
                backend = HiggsfieldVideoBackend(
                    api_key=credential.api_key,
                    model=model or self.default_model_id,
                    base_url=credential.base_url or BASE_URL,
                )
            except ValueError:
                raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_CREDENTIAL_UNAVAILABLE") from None
            return backend, current

    async def ready_catalog(self, workspace: str, records: list[dict[str, object]]) -> set[str]:
        ready: set[str] = set()
        async with self.sessions() as session:
            for record in records:
                if record["providerId"] != self.provider_id or record["providerModelName"] not in MODELS:
                    continue
                model = await session.get(ModelDefinitionRow, str(record["registryKey"]))
                if model is None or not model.active:
                    continue
                try:
                    await self._backend(workspace, model.credential_ref or "", model=str(record["providerModelName"]))
                except (GenerationProviderGatewayError, ValueError):
                    continue
                ready.add(model.registry_key)
        return ready

    def video_request(self, request: GenerationRequest, output: Path, inputs: list[Path]) -> VideoGenerationRequest:
        if request.media_type.value != "video" or request.capability not in CAPABILITIES:
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_PARAMETERS_INVALID")
        params = request.provider_parameters()
        if set(params) - _PARAMETERS:
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_PARAMETERS_INVALID")
        duration_ms = params.get("duration_ms")
        seconds = params.get("duration_seconds", 5)
        if type(seconds) is not int:
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_PARAMETERS_INVALID")
        if duration_ms is not None:
            if (
                type(duration_ms) is not int
                or duration_ms % 1000
                or ("duration_seconds" in params and duration_ms != seconds * 1000)
            ):
                raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_PARAMETERS_INVALID")
            seconds = duration_ms // 1000
        resolution, ratio = params.get("resolution", "720p"), params.get("aspect_ratio", "9:16")
        sound, negative = params.get("generate_audio", True), params.get("negative_prompt", "")
        if (
            type(seconds) is not int
            or not isinstance(resolution, str)
            or not isinstance(ratio, str)
            or type(sound) is not bool
            or not isinstance(negative, str)
            or ratio not in ASPECT_RATIOS
        ):
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_PARAMETERS_INVALID")
        validate_input_media(request)
        maximum = HiggsfieldVideoBackend.video_capabilities_for_model(
            request.requested_model_id or self.default_model_id
        ).max_reference_images
        if (
            (request.capability == "image_to_video" and len(request.resolved_input_assets) != 1)
            or (request.capability == "first_last_video" and len(request.resolved_input_assets) != 2)
            or len(request.resolved_input_assets) > maximum
            or any(
                item.media_type != "image"
                or item.size_bytes > 20 * 1024 * 1024
                or item.mime_type not in {"image/jpeg", "image/png", "image/webp"}
                for item in request.resolved_input_assets
            )
            or sum(item.size_bytes for item in request.resolved_input_assets) > 100 * 1024 * 1024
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
                "resolution": (video.resolution or "720p").upper(),
                "aspect_ratio": video.aspect_ratio,
                "generate_audio": video.generate_audio,
            },
        }

    async def admission(self, context: TrustedWorkspaceContext, request: GenerationRequest, route: ModelRouteDecision):
        if route.provider_id != self.provider_id or route.model_id not in MODELS:
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_PARAMETERS_INVALID")
        backend, revision = await self._backend(context.workspace_id, route.credential_ref or "", model=route.model_id)
        video = self.video_request(request, self.root / "validation.mp4", [])
        # Validate model output limits without reading or staging user media.
        from lib.config.registry import model_info_for

        info = model_info_for(self.provider_id, route.model_id)
        if (
            info is None
            or video.duration_seconds not in info.supported_durations
            or video.resolution not in info.resolutions
            or backend.video_capabilities.max_prompt_chars is not None
            and len(video.prompt) > backend.video_capabilities.max_prompt_chars
        ):
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_PARAMETERS_INVALID")
        amount, currency = CostCalculator().calculate_cost(
            self.provider_id,
            PricingParams(
                call_type="video",
                model=route.model_id,
                resolution=video.resolution,
                duration_seconds=video.duration_seconds,
            ),
        )
        rate = Decimal("1")
        if route.currency != currency:
            try:
                rates = json.loads(os.environ.get("XINGJING_M06_HIGGSFIELD_EXCHANGE_RATES", "{}"))
                rate = Decimal(str(rates[route.pricing_version]))
            except (ValueError, KeyError, TypeError, InvalidOperation):
                raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_PRICE_UNAVAILABLE") from None
            if route.currency != "CNY" or not rate.is_finite() or not Decimal("0") < rate <= Decimal("100"):
                raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_PRICE_UNAVAILABLE")
        minor = int((Decimal(str(amount)) * rate * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        if minor > route.estimated_minor:
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_PRICE_UNAVAILABLE")

        async def prepare(session: AsyncSession, task: GenerationTask) -> None:
            session.add(
                HiggsfieldJobRow(
                    task_id=task.task_id,
                    workspace_id=context.workspace_id,
                    project_id=request.project_id,
                    request_fingerprint=task.request_fingerprint,
                    model_id=route.model_id,
                    credential_ref=route.credential_ref,
                    credential_revision=revision,
                    status="queued",
                    pricing_version=route.pricing_version,
                    currency=route.currency,
                    result={
                        "pricing": {
                            "supplierCurrency": currency,
                            "supplierAmount": str(amount),
                            "exchangeRate": str(rate),
                        }
                    },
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
            row = await session.get(HiggsfieldJobRow, task_id)
        if row is None or (row.workspace_id, row.project_id) != (request.workspace_id, request.project_id):
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN")
        if row.request_fingerprint != compute_request_fingerprint(request):
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN")
        if row.provider_job_id:
            return ProviderSubmission(provider_job_id=row.provider_job_id, accepted_at=row.updated_at)
        if datetime.now(UTC) >= deadline:
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN")
        retryable = row.status in {"unknown", "dispatching"} and row.updated_at.replace(tzinfo=UTC) < datetime.now(
            UTC
        ) - timedelta(seconds=120)
        if row.status != "queued" and not retryable:
            raise GenerationProviderGatewayError(row.error_code or "GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN")
        try:
            backend, _ = await self._backend(
                row.workspace_id, row.credential_ref, revision=row.credential_revision, model=row.model_id
            )
            inputs = []
            for item in request.resolved_input_assets:
                await read_verified_input(self._artifact_store, item)
                inputs.append(self._artifact_store.resolve_object_key(item.object_key))
            video = self.video_request(request, self.root / f"{task_id}.mp4", inputs)
            if row.submission:
                endpoint, payload = row.submission["endpoint"], row.submission["payload"]
            else:
                async with httpx.AsyncClient(timeout=httpx.Timeout(90, connect=10)) as client:
                    endpoint, payload = await backend.prepare_payload(client, video)
        except (ValueError, GenerationProviderGatewayError, httpx.HTTPError) as error:
            code = (
                str(error)
                if isinstance(error, GenerationProviderGatewayError)
                else "GENERATION_HIGGSFIELD_PARAMETERS_INVALID"
            )
            if isinstance(error, httpx.HTTPStatusError):
                code = {
                    401: "GENERATION_HIGGSFIELD_AUTH_FAILED",
                    402: "GENERATION_HIGGSFIELD_BALANCE_INSUFFICIENT",
                    403: "GENERATION_HIGGSFIELD_BALANCE_INSUFFICIENT",
                    429: "GENERATION_HIGGSFIELD_RATE_LIMITED",
                }.get(error.response.status_code, "GENERATION_HIGGSFIELD_GENERATION_FAILED")
            elif isinstance(error, httpx.HTTPError):
                code = "GENERATION_HIGGSFIELD_GENERATION_FAILED"
            async with self.sessions.begin() as session:
                await session.execute(
                    update(HiggsfieldJobRow)
                    .where(HiggsfieldJobRow.task_id == task_id, HiggsfieldJobRow.status == "queued")
                    .values(status="rejected", error_code=code, updated_at=datetime.now(UTC))
                )
            raise GenerationProviderGatewayError(code) from error
        async with self.sessions.begin() as session:
            parent = await session.get(
                TaskRow, (request.workspace_id, request.project_id, task_id), with_for_update=True
            )
            if parent is None or parent.status != TaskStatus.QUEUED.value:
                raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN")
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
                raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN")
            if reservation.dispatch_started_at is None:
                reservation.dispatch_started_at = datetime.now(UTC)
            claimed = await session.execute(
                update(HiggsfieldJobRow)
                .where(
                    HiggsfieldJobRow.task_id == task_id,
                    HiggsfieldJobRow.status == row.status,
                    HiggsfieldJobRow.updated_at == row.updated_at,
                )
                .values(
                    status="dispatching",
                    submission={"endpoint": endpoint, "payload": payload},
                    updated_at=datetime.now(UTC),
                )
                .returning(HiggsfieldJobRow.task_id)
            )
            if claimed.scalar_one_or_none() is None:
                raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN")
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(60, connect=10)) as client:
                receipt = await backend.submit_once(client, endpoint, payload, task_id)
                job_id = receipt["request_id"]
        except httpx.HTTPStatusError as error:
            code = {
                401: "AUTH_FAILED",
                402: "BALANCE_INSUFFICIENT",
                403: "BALANCE_INSUFFICIENT",
                422: "PARAMETERS_INVALID",
                404: "MODEL_UNAVAILABLE",
                423: "MODEL_UNAVAILABLE",
                429: "RATE_LIMITED",
            }.get(error.response.status_code, "PARAMETERS_INVALID")
            definitive = 400 <= error.response.status_code < 500 and error.response.status_code not in {408, 409}
            await self._set(
                task_id,
                status="rejected" if definitive else "unknown",
                error_code=f"GENERATION_HIGGSFIELD_{code}"
                if definitive
                else "GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN",
            )
            raise GenerationProviderGatewayError(
                f"GENERATION_HIGGSFIELD_{code}" if definitive else "GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN"
            ) from None
        except (httpx.HTTPError, ValueError, RuntimeError) as error:
            logger.warning("Higgsfield submission %s awaiting reconciliation (%s)", task_id, type(error).__name__)
            await self._set(task_id, status="unknown", error_code="GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN")
            raise GenerationProviderGatewayError("GENERATION_HIGGSFIELD_SUBMISSION_UNKNOWN") from None
        now = datetime.now(UTC)
        await self._set(
            task_id,
            status="accepted",
            provider_job_id=job_id,
            status_url=receipt["status_url"],
            cancel_url=receipt["cancel_url"],
        )
        return ProviderSubmission(provider_job_id=job_id, accepted_at=now)

    async def _set(self, task_id: str, **values) -> None:
        async with self.sessions.begin() as session:
            await session.execute(
                update(HiggsfieldJobRow)
                .where(HiggsfieldJobRow.task_id == task_id)
                .values(
                    **values,
                    updated_at=datetime.now(UTC),
                )
            )

    async def cancel(self, provider_job_id: str) -> bool:
        async with self.sessions() as session:
            row = await session.scalar(
                select(HiggsfieldJobRow).where(HiggsfieldJobRow.provider_job_id == provider_job_id)
            )
        if row is None:
            raise GenerationProviderGatewayError("GENERATION_PROVIDER_CANCELLATION_FAILED")
        backend, _ = await self._backend(
            row.workspace_id, row.credential_ref, revision=row.credential_revision, model=row.model_id
        )
        try:
            async with httpx.AsyncClient(timeout=30) as client:
                state = (await backend.query_task(client, row.status_url or ""))["status"]
                if state == "canceled":
                    return True
                if state != "queued":
                    return False
                return await backend.cancel_pending_task(client, row.cancel_url or "")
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
                logger.warning("Higgsfield reconciliation deferred (%s)", type(error).__name__)
            await asyncio.sleep(10)

    async def poll_once(self, runtime: GenerationRuntime) -> None:
        async with self.sessions() as session:
            rows = (
                await session.execute(
                    select(HiggsfieldJobRow, TaskRow.snapshot)
                    .join(
                        TaskRow,
                        (TaskRow.task_id == HiggsfieldJobRow.task_id)
                        & (TaskRow.workspace_id == HiggsfieldJobRow.workspace_id)
                        & (TaskRow.project_id == HiggsfieldJobRow.project_id),
                    )
                    .where(
                        TaskRow.status.in_(["queued", "running", "cancelling"]),
                        HiggsfieldJobRow.status.in_(["queued", "accepted", "rejected", "dispatching", "unknown"]),
                    )
                    .order_by(HiggsfieldJobRow.updated_at)
                    .limit(100)
                )
            ).all()
        for row, snapshot in rows:
            try:
                task = GenerationTask.model_validate(snapshot)
                if row.status == "rejected":
                    await self.reject(runtime, task, row.error_code or "GENERATION_HIGGSFIELD_PARAMETERS_INVALID")
                elif row.status == "queued":
                    if row.created_at.replace(tzinfo=UTC) < datetime.now(UTC) - timedelta(seconds=90):
                        await self.submit(task.request, task_id=task.task_id, attempt=1, deadline=task.timeout_at)
                elif row.status in {"dispatching", "unknown"}:
                    if (
                        row.submission
                        and datetime.now(UTC) < task.timeout_at
                        and row.updated_at.replace(tzinfo=UTC) < datetime.now(UTC) - timedelta(seconds=120)
                    ):
                        await self.submit(task.request, task_id=task.task_id, attempt=1, deadline=task.timeout_at)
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
                logger.warning("Higgsfield task %s reconciliation deferred (%s)", row.task_id, type(error).__name__)

    async def reject(self, runtime: GenerationRuntime, task: GenerationTask, code: str) -> GenerationTask:
        assert runtime.repository is not None
        failed = fail_task(task, failure=Failure(code=code, message=code, retryable=True), at=datetime.now(UTC))
        failed = await runtime.repository.save_with_billing_release(
            failed,
            expected_version=task.version,
            event_id=f"higgsfield-rejected:{task.task_id}",
        )
        await runtime.repository.append_audit(
            ImmutableAuditRecord(
                audit_id=f"higgsfield-rejected:{task.task_id}",
                workspace_id=task.request.workspace_id,
                project_id=task.request.project_id,
                task_id=task.task_id,
                request_id=task.task_id,
                actor_id="provider:higgsfield",
                action="generation.provider_rejected",
                result=code,
                before={},
                after={"status": "failed", "code": code},
                occurred_at=failed.updated_at,
            )
        )
        return failed

    async def _poll_result(self, runtime: GenerationRuntime, row: HiggsfieldJobRow, task: GenerationTask) -> None:
        backend, _ = await self._backend(
            row.workspace_id, row.credential_ref, revision=row.credential_revision, model=row.model_id
        )
        async with httpx.AsyncClient(timeout=30) as client:
            result = await backend.query_task(client, row.status_url or "")
        state = {"completed": "succeeded", "canceled": "cancelled", "nsfw": "failed"}.get(
            result["status"], result["status"]
        )
        if state not in {"succeeded", "failed", "cancelled"}:
            return
        payload: dict[str, object] = {
            "workspaceId": row.workspace_id,
            "projectId": row.project_id,
            "taskId": row.task_id,
            "providerJobId": row.provider_job_id,
            "attempt": task.attempt,
            "eventId": f"higgsfield:{row.provider_job_id}:{state}",
            "status": state,
            "billing": {
                "currency": row.currency,
                "estimatedMinor": row.estimated_minor,
                "actualMinor": row.actual_minor if state == "succeeded" else 0,
                "pricingVersion": row.pricing_version,
            },
        }
        if state == "succeeded":
            requested = self.video_request(task.request, self.root / "validation.mp4", [])
            duration = requested.duration_seconds
            output = self.root / f"{row.task_id}.mp4"
            self.root.mkdir(parents=True, exist_ok=True)
            if not output.is_file():
                temporary = output.with_suffix(f".{uuid4().hex}.downloading")
                try:
                    await download_video(backend.video_url(result), temporary)
                    await asyncio.to_thread(temporary.replace, output)
                finally:
                    temporary.unlink(missing_ok=True)
            payload["outputs"] = [
                {
                    "assetId": str(uuid5(NAMESPACE_URL, f"higgsfield:{row.task_id}")),
                    "sourcePath": str(output),
                    "durationMs": duration * 1000,
                }
            ]
        else:
            if state == "cancelled" and task.status != TaskStatus.CANCELLING:
                payload["status"] = "failed"
            payload.update(
                failureCode="GENERATION_HIGGSFIELD_CONTENT_REJECTED"
                if result["status"] == "nsfw"
                else "GENERATION_HIGGSFIELD_GENERATION_FAILED"
                if state == "failed"
                else "GENERATION_HIGGSFIELD_CANCELLED",
                failureMessage="GENERATION_HIGGSFIELD_GENERATION_FAILED"
                if state == "failed"
                else "GENERATION_HIGGSFIELD_CANCELLED",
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
            result={**(row.result or {}), "status": state, "usage": result.get("usage", {})},
        )
