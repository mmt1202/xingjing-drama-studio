"""Review and freeze the real production inputs of a project canvas without a shot."""

from __future__ import annotations

import hashlib
import json
from typing import Annotated, Literal, cast

from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from server.xingjing_assets_persistence.repository import AssetRow, AssetVersionRow
from server.xingjing_generation.contracts import (
    GenerationAssetReference,
    GenerationBudgetScope,
    GenerationRequest,
    MediaType,
)
from server.xingjing_generation.creative_trace import aspect_ratio_conflict, media_creative_trace
from server.xingjing_generation.shot_operations import ShotMediaOperation, SourceId, ordered_inputs
from server.xingjing_identity_context import TrustedWorkspaceContext

from .input_assets import GenerationInputResolver, current_catalog_image_version


class CanvasReference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assetId: SourceId
    versionId: SourceId | None = None
    role: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


class CanvasCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: SourceId
    taskId: SourceId | None = None
    mediaType: Literal["image", "video"]


class FreeCanvasDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    media: Literal["image", "video"]
    prompt: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100_000)]
    references: Annotated[list[CanvasReference], Field(max_length=16)]
    sourceCandidate: CanvasCandidate | None = None
    editReferenceId: SourceId | None = None
    uploadIds: list[SourceId] = Field(default_factory=list, max_length=6)
    aspectRatio: Literal["9:16", "16:9", "1:1"] = "9:16"
    duration: Annotated[int, Field(strict=True, ge=1, le=180)] | None = None
    aiOptions: dict[str, JsonValue] = Field(default_factory=dict)

    def operation(self) -> tuple[ShotMediaOperation | None, list[CanvasReference]]:
        refs, parent = self.references, self.sourceCandidate
        if len({ref.assetId for ref in refs}) != len(refs):
            raise ValueError("GENERATION_INPUT_ASSET_DUPLICATE")
        if parent and parent.id in {ref.assetId for ref in refs}:
            raise ValueError("GENERATION_INPUT_ASSET_DUPLICATE")
        first = [ref for ref in refs if ref.role == "firstFrame"]
        last = [ref for ref in refs if ref.role == "lastFrame"]
        source = {"sourceId": parent.id, "sourceTaskId": parent.taskId} if parent else {}
        if self.editReferenceId:
            if (
                self.media != "image"
                or parent
                or self.editReferenceId not in {r.assetId for r in refs}
                or first
                or last
            ):
                raise ValueError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
            return ShotMediaOperation(kind="variant", sourceId=self.editReferenceId), refs
        if self.media == "image":
            if first or last or parent and parent.mediaType != "image":
                raise ValueError("GENERATION_INPUT_ROLES_UNSUPPORTED")
            return (ShotMediaOperation(kind="variant", **source) if parent else None), refs
        if parent and parent.mediaType == "video":
            if refs:
                raise ValueError("GENERATION_INPUT_COUNT_INVALID")
            return ShotMediaOperation(kind="extend", **source), refs
        if first or last or parent:
            if len(first) + int(parent is not None) != 1 or len(last) > 1 or len(first) + len(last) != len(refs):
                raise ValueError("GENERATION_INPUT_ROLES_UNSUPPORTED")
            return ShotMediaOperation(kind="first_last" if last else "first_frame", **source), [*first, *last]
        return None, refs

    def signature(self) -> str:
        # Saved free-canvas reviews use this signature on resubmission.
        fields = self.model_dump(mode="json")
        if not self.uploadIds:
            fields.pop("uploadIds")
        if not self.editReferenceId:
            fields.pop("editReferenceId")
        return fingerprint(fields)


def fingerprint(data: object) -> str:
    return hashlib.sha256(
        json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


async def canvas_inputs(
    draft: FreeCanvasDraft,
    context: TrustedWorkspaceContext,
    project: str,
    sessions: async_sessionmaker[AsyncSession],
    resolver: GenerationInputResolver,
) -> tuple[GenerationRequest, list[dict[str, object]]]:
    operation, refs = draft.operation()
    parent = draft.sourceCandidate
    selectors: list[GenerationAssetReference] = []
    labels: dict[str, dict[str, object]] = {}
    if refs and "asset.view" not in context.permissions:
        raise PermissionError("asset.view")
    async with sessions() as session:
        for ref in refs:
            key = (context.tenant_id, context.workspace_id, ref.assetId)
            asset = await session.get(AssetRow, key)
            if not asset:
                raise ValueError("GENERATION_INPUT_ASSET_NOT_ACCESSIBLE")
            if asset.kind == "voice":
                raise ValueError("GENERATION_INPUT_MEDIA_TYPE_INVALID")
            if ref.versionId:
                version = await session.get(AssetVersionRow, (*key, ref.versionId))
            else:
                version = await current_catalog_image_version(session, asset)
            if not version:
                raise ValueError(
                    "GENERATION_INPUT_ASSET_VERSION_NOT_FOUND"
                    if ref.versionId or asset.kind != "character"
                    else "GENERATION_INPUT_ASSET_MEDIA_REQUIRED"
                )
            selectors.append(
                GenerationAssetReference(
                    asset_id=ref.assetId,
                    asset_version_id=version.version_id,
                    asset_content_sha256=version.content_sha256,
                )
            )
            labels[ref.assetId] = {
                "name": asset.name,
                "role": ref.role,
                "version": version.sequence,
                "versionId": version.version_id,
            }
    request = GenerationRequest(
        workspace_id=context.workspace_id,
        project_id=project,
        media_type=MediaType(draft.media),
        capability=operation.capability if operation else f"{draft.media}_generation",
        prompt=draft.prompt,
        ai_options=draft.aiOptions or None,
        budget_scope=GenerationBudgetScope(kind="project_shared"),
        input_asset_ids=ordered_inputs([ref.assetId for ref in refs], draft.uploadIds, operation),
        input_asset_references=tuple(selectors),
        parameters={
            "aspect_ratio": draft.aspectRatio,
            **({"duration_seconds": draft.duration} if draft.media == "video" and draft.duration else {}),
            **({"shot_operation": operation.payload()} if operation else {}),
            **({"shot_reference_roles": {ref.assetId: ref.role for ref in refs}} if refs else {}),
        },
    )
    resolved = await resolver.resolve(context, project, request)
    materials: list[dict[str, object]] = []
    for item in resolved.resolved_input_assets:
        label = labels.get(item.asset_id, {})
        if parent and item.asset_id == parent.id:
            if item.media_type != parent.mediaType or parent.taskId and item.source_task_id != parent.taskId:
                raise ValueError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
            label = {
                "role": "firstFrame" if operation and operation.kind in {"first_frame", "first_last"} else "candidate",
                "name": "",
            }
        elif (
            item.media_type != ("video" if label.get("role") == "motion" else "image")
            or draft.media == "image"
            and item.media_type == "video"
        ):
            raise ValueError("GENERATION_INPUT_MEDIA_TYPE_INVALID")
        materials.append({"id": item.asset_id, "mediaType": item.media_type, **label})
    return resolved, materials


async def review_free_canvas(runtime, context: TrustedWorkspaceContext, project: str, draft: FreeCanvasDraft):
    resolved, references = await runtime.resolve_canvas_inputs(context, project, draft)
    return await review_canvas_request(runtime, context, resolved, references, draft.signature())


async def review_canvas_request(runtime, context, resolved: GenerationRequest, references, signature: str):
    project = resolved.project_id
    model = (resolved.ai_options or {}).get("model")
    offers = await runtime.creator_services(
        context,
        resolved.media_type.value,
        [resolved.capability],
        project_id=project,
        model=model if isinstance(model, str) else None,
    )
    offer = offers[0] if offers else {}
    if (
        not offer.get("available")
        or not isinstance(offer.get("currency"), str)
        or type(offer.get("estimatedMinor")) is not int
    ):
        raise ValueError("MODEL_ROUTE_UNAVAILABLE")
    if references and not offer.get("acceptsReferences"):
        raise ValueError("GENERATION_PROVIDER_INPUT_CONTRACT_UNAVAILABLE")
    trace = media_creative_trace(resolved, references=references)
    actual = await runtime.describe_creative_trace(context, resolved, trace, validate_images=True)
    quote = {key: offer.get(key) for key in ("currency", "estimatedMinor", "successfulOutputMinor")}
    token = fingerprint(
        [context.workspace_id, project, context.actor_id, signature, resolved.model_dump(mode="json"), actual, quote]
    )
    request = resolved.model_copy(
        update={
            "parameters": {
                **resolved.parameters,
                "canvas_draft_hash": signature,
                "canvas_review_token": token,
                "canvas_creative_trace": cast(JsonValue, actual),
            }
        }
    )
    return request, {
        "prompt": actual["prompt"],
        "trace": actual,
        "previewToken": token,
        "quote": quote,
        "videoOptions": offer.get("videoOptions"),
        "outputAspectRatio": resolved.parameters.get("aspect_ratio"),
        "aspectRatioConflict": aspect_ratio_conflict(
            resolved.prompt, actual["settings"].get("aspect_ratio", resolved.parameters.get("aspect_ratio"))
        ),
    }
