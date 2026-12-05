"""Execute a creator's instruction against the media selected in their canvas conversation."""

from __future__ import annotations

import asyncio
import json
from math import log
from pathlib import Path
from typing import Annotated, Any, Literal

from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from server.xingjing_ai.service import AiConfigurationError, object_options
from server.xingjing_budget import BudgetError
from server.xingjing_generation.contracts import GenerationRequest, TaskStatus, read_expected_quote
from server.xingjing_generation.shot_operations import SourceId
from server.xingjing_generation_persistence import GenerationBillingError, TaskScopeNotFound
from server.xingjing_generation_runtime.free_canvas import (
    CanvasCandidate,
    CanvasReference,
    FreeCanvasDraft,
    fingerprint,
    review_canvas_request,
)
from server.xingjing_generation_runtime.runtime import GenerationRuntime, GenerationRuntimeUnavailable
from server.xingjing_identity_context import TrustedWorkspaceContext

from .models import TurnInput
from .types import CreativeError


class CanvasTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nodeId: str = Field(min_length=1, max_length=256)
    kind: Literal["asset", "candidate", "generator"]
    media: Literal["image", "video"]
    assetId: SourceId | None = None
    versionId: SourceId | None = None
    expectedOutput: SourceId | None = None
    sourceCandidate: CanvasCandidate | None = None
    references: list[CanvasReference] = Field(default_factory=list, max_length=16)
    aspectRatio: Literal["9:16", "16:9", "1:1"] | None = None
    duration: Annotated[int, Field(strict=True, ge=1, le=180)] | None = None
    blocked: bool = False

    @property
    def action(self) -> str:
        return "shotImage" if self.media == "image" else "shotVideo"

    def basis(self) -> str:
        return fingerprint(self.model_dump(exclude={"blocked"}))


def canvas_target(turn: TurnInput) -> CanvasTarget | None:
    if "canvasTarget" not in turn.context:
        return None
    try:
        target = CanvasTarget.model_validate(turn.context["canvasTarget"])
    except ValidationError as error:
        raise CreativeError("CREATIVE_INPUT_INVALID") from error
    shot = turn.context.get("shotSource")
    owner = shot.get("shot") if isinstance(shot, dict) else "free"
    if turn.topic != "shot" or turn.scopeKey != f"canvas:{owner}:{target.nodeId}" or turn.action:
        raise CreativeError("CREATIVE_INPUT_INVALID")
    if target.kind == "candidate" and (not target.sourceCandidate or target.sourceCandidate.mediaType != target.media):
        raise CreativeError("CREATIVE_INPUT_INVALID")
    return target


def _image_ratio(path: str) -> str:
    with Image.open(path) as image:
        width, height = image.size
    ratios = {
        "16:9": 16 / 9,
        "9:16": 9 / 16,
        "1:1": 1,
        "3:2": 1.5,
        "2:3": 2 / 3,
        "4:3": 4 / 3,
        "3:4": 0.75,
        "21:9": 21 / 9,
    }
    return min(ratios, key=lambda ratio: abs(log(width / height / ratios[ratio])))


async def _current_source(runtime, context, project, target: CanvasTarget, exchanges, *, for_preview=False):
    for exchange in reversed(exchanges):
        result = exchange["assistant"].get("canvasRun") or {}
        if result.get("basis") != target.basis() or not result.get("taskId"):
            continue
        task = await runtime.get_task(context, project, result["taskId"])
        if task.status in {TaskStatus.FAILED, TaskStatus.TIMEOUT, TaskStatus.CANCELLED}:
            continue
        if task.status != TaskStatus.SUCCEEDED:
            if for_preview:
                continue
            raise CreativeError("CREATIVE_CANVAS_PREVIOUS_RUNNING", 409)
        if not task.output_asset_ids:
            raise CreativeError("GENERATION_INPUT_ASSET_MEDIA_NOT_FOUND")
        return CanvasCandidate(id=task.output_asset_ids[0], taskId=task.task_id, mediaType=target.media)
    return target.sourceCandidate


def _check_selected_output(target: CanvasTarget, source: CanvasCandidate | None, resolved: GenerationRequest) -> None:
    if target.expectedOutput and source == target.sourceCandidate:
        if (
            not resolved.resolved_input_assets
            or resolved.resolved_input_assets[0].generated_asset_id != target.expectedOutput
        ):
            raise ValueError("GENERATION_INPUT_ASSET_MEDIA_MISMATCH")


async def selected_chat_image(runtime, context, project, target: CanvasTarget, exchanges) -> tuple[str, Path] | None:
    if target.blocked or target.media != "image":
        return None
    try:
        source = await _current_source(runtime, context, project, target, exchanges, for_preview=True)
        refs = target.references if target.kind == "asset" and not source else []
        if not source and not refs:
            return None
        draft = FreeCanvasDraft(
            media="image", prompt="Inspect the selected artwork", references=refs, sourceCandidate=source
        )
        resolved, _ = await runtime.resolve_canvas_inputs(context, project, draft)
        _check_selected_output(target, source, resolved)
        if not resolved.resolved_input_assets:
            return None
        item = resolved.resolved_input_assets[0]
        _, path = await runtime.generated_artifact_file(context, item.source_project_id, item.generated_asset_id)
        return item.generated_asset_id, Path(path)
    except (PermissionError, ValueError, TaskScopeNotFound, GenerationRuntimeUnavailable, OSError):
        return None


async def _video_take(runtime, context, project, source: CanvasCandidate, prompt: str, uploads, options):
    # Re-shoot a generated clip with its original inputs and length. Extending the clip changes the edit.
    asset, _ = await runtime.generated_artifact_file(context, project, source.id)
    previous = await runtime.get_task(context, project, asset.task_id)
    if source.taskId and source.taskId != previous.task_id or source.id not in previous.output_asset_ids:
        raise ValueError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
    original = previous.request
    if original.media_type.value != "video" or original.capability == "media_import":
        raise CreativeError("CREATIVE_CANVAS_VIDEO_SOURCE_REQUIRED")
    parameters = original.provider_parameters()
    for field in ("shot_operation", "shot_reference_roles"):
        if field in original.parameters:
            parameters[field] = original.parameters[field]
    request = GenerationRequest(
        workspace_id=context.workspace_id,
        project_id=project,
        media_type=original.media_type,
        capability=original.capability,
        prompt=prompt,
        parameters=parameters,
        ai_options=options or None,
        input_asset_ids=tuple(dict.fromkeys([*original.input_asset_ids, *uploads])),
        input_asset_references=original.input_asset_references,
        budget_scope=original.budget_scope,
    )
    return await runtime.resolve_generation_inputs(context, project, request)


async def run_canvas_action(
    runtime: GenerationRuntime,
    context: TrustedWorkspaceContext,
    project: str,
    target: CanvasTarget,
    prompt: str,
    turn: TurnInput,
    scope: str,
    exchanges,
    *,
    from_original: bool = False,
    output_ratio: str | None = None,
) -> dict[str, Any]:
    result: dict[str, Any] = {"media": target.media, "basis": target.basis(), "prompt": prompt}
    key = "canvas-chat-" + fingerprint([scope, turn.clientTurnId])
    try:
        if "generation.manage" not in context.permissions:
            raise PermissionError("generation.manage")
        if runtime.repository is None:
            raise GenerationRuntimeUnavailable("GENERATION_RUNTIME_UNAVAILABLE")
        existing = await runtime.repository.get_by_idempotency_scope(
            f"{context.workspace_id}:{key}", project_id=project
        )
        if existing:
            return {**result, "taskId": existing.task_id, "prompt": existing.request.prompt}
        if target.blocked:
            raise CreativeError("CREATIVE_CANVAS_INPUT_NOT_READY")
        source = (
            target.sourceCandidate
            if from_original
            else await _current_source(runtime, context, project, target, exchanges)
        )
        options = await object_options(
            context.workspace_id,
            project,
            context.actor_id,
            target.media,
            json.dumps(["canvas", target.nodeId, target.media], ensure_ascii=False, separators=(",", ":")),
        )
        if (
            source
            and source.mediaType == "video"
            and target.media == "video"
            and (target.kind == "candidate" or source != target.sourceCandidate)
        ):
            resolved = await _video_take(runtime, context, project, source, prompt, turn.referenceIds, options)
            materials = [{"id": ref.asset_id, "mediaType": ref.media_type} for ref in resolved.resolved_input_assets]
        else:
            refs = target.references
            editing_catalog = target.kind == "asset" and bool(refs) and source is None
            if target.kind == "asset" and source is not None:
                refs = []
            draft = FreeCanvasDraft(
                media=target.media,
                prompt=prompt,
                references=refs,
                sourceCandidate=source,
                editReferenceId=refs[0].assetId if editing_catalog else None,
                uploadIds=turn.referenceIds,
                aspectRatio=target.aspectRatio or "9:16",
                duration=target.duration,
                aiOptions=options,
            )
            resolved, materials = await runtime.resolve_canvas_inputs(context, project, draft)
            _check_selected_output(target, source, resolved)
            if (
                not output_ratio
                and (not target.aspectRatio or source != target.sourceCandidate)
                and resolved.resolved_input_assets
                and target.media == "image"
            ):
                ref = resolved.resolved_input_assets[0]
                if ref.media_type == "image" and not ref.asset_id.startswith("creative-ref-"):
                    _, path = await runtime.generated_artifact_file(
                        context, ref.source_project_id, ref.generated_asset_id
                    )
                    output_ratio = await asyncio.to_thread(_image_ratio, path)
        if output_ratio:
            resolved = resolved.model_copy(update={"parameters": {**resolved.parameters, "aspect_ratio": output_ratio}})
        result["sourceBase"] = (
            "latest"
            if source and source != target.sourceCandidate
            else "original"
            if source or target.expectedOutput
            else "new"
        )
        signature = fingerprint([target.basis(), resolved.model_dump(mode="json")])
        reviewed, preview = await review_canvas_request(runtime, context, resolved, materials, signature)
        if preview.get("aspectRatioConflict"):
            raise ValueError("GENERATION_ASPECT_RATIO_CONFLICT")
        task = await runtime.submit(
            context, project, reviewed, idempotency_key=key, expected_quote=read_expected_quote(preview["quote"])
        )
        return {**result, "taskId": task.task_id, "prompt": reviewed.prompt}
    except PermissionError:
        code = "PERMISSION_DENIED"
    except (AiConfigurationError, BudgetError, CreativeError, GenerationRuntimeUnavailable) as error:
        code = error.code
    except TaskScopeNotFound:
        code = "GENERATION_INPUT_ASSET_NOT_ACCESSIBLE"
    except (ValueError, GenerationBillingError) as error:
        code = str(error)
    except OSError:
        code = "GENERATION_INPUT_ASSET_MEDIA_NOT_FOUND"
    return {**result, "errorCode": code if code.isascii() and code.isupper() else "CREATIVE_SERVICE_UNAVAILABLE"}
