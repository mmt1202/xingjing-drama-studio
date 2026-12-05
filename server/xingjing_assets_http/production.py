"""Advance each confirmed asset order one durable step at a time."""

from __future__ import annotations

import asyncio
import hashlib
import logging
from collections.abc import Mapping
from typing import TYPE_CHECKING

from server.xingjing_assets.character_artwork import character_artwork_for_versions
from server.xingjing_assets.contracts import Asset, AssetKind
from server.xingjing_assets.errors import VersionConflict
from server.xingjing_assets.joint_speech import extracted_joint_speakers
from server.xingjing_assets.service import AssetService
from server.xingjing_assets_persistence import AssetScope
from server.xingjing_assets_persistence.production import ProductionRow
from server.xingjing_identity_context import TrustedWorkspaceContext

from .profile_draft import PROFILE_TYPES
from .router import (
    ContextAssetRepository,
    StoryboardImpactQuery,
    _digest,
    _draft_profile,
    _owned_asset,
    _submit_character_derivative,
    adopt_image,
    submit_reference,
)

if TYPE_CHECKING:
    from server.xingjing_assets_runtime.runtime import AssetRuntime

logger = logging.getLogger(__name__)
ACTIVE_IMAGES = {"queued", "running", "publishing", "retrying", "checking", "cancelling"}


def adopted_image(asset: Asset) -> bool:
    if asset.kind is AssetKind.CHARACTER:
        return "image_generation" in character_artwork_for_versions(asset.versions, asset.current_version_id)
    content = asset.current_version.content
    return bool(content.get("generatedAssetId") and content.get("generatedMediaType") == "image")


async def advance(runtime: AssetRuntime, row: ProductionRow) -> tuple[str, str, int]:
    data = row.data
    step_options = data.get("stepAiOptions", {}).get(row.step)
    quote = data.get("stepQuotes", {}).get(row.step)
    expected_quote = (quote[0], quote[1], quote[2]) if quote is not None else None
    context = TrustedWorkspaceContext(
        row.tenant_id, row.workspace_id, data["actor"], row.run_id, frozenset(data["permissions"]), data["role"]
    )
    scope = AssetScope(row.tenant_id, row.workspace_id)
    repo = runtime.repository
    if repo is None or not runtime.project_exists(context, row.project_id):
        raise LookupError("PROJECT_NOT_FOUND")
    asset = _owned_asset(repo, scope, row.project_id, row.asset_id)
    if extracted_joint_speakers(asset) and not data.get("task"):
        return "done", row.step, 0
    # Using a distinct key for each write makes a restart between the write and its checkpoint safe.
    key = f"asset-batch:{row.run_id}:{row.asset_id}:{row.step}"
    payload = {"source": data["source"], "step": row.step}
    adapter = ContextAssetRepository(
        repo, scope, context, action="produce", idempotency_key=key, request_payload=payload
    )
    service = AssetService(adapter, StoryboardImpactQuery(runtime, context, row.project_id))

    def finish() -> tuple[str, str, int]:
        remaining = data["steps"][data["steps"].index(row.step) + 1 :]
        data.pop("task", None)
        return ("active", remaining[0], 0) if remaining else ("done", row.step, 0)

    replay = repo.replay(scope, idempotency_key=key, fingerprint=_digest({"action": "produce", "payload": payload}))
    if replay and asset.current_version_id == replay.current_version_id:
        data["source"] = replay.current_version_id
        return finish()
    if asset.current_version_id != data["source"]:
        raise VersionConflict("ASSET_VERSION_CONFLICT")
    if row.step == "profile":
        fields = {
            field: asset.name if field == "name" else str(asset.current_version.content.get(field) or "")
            for field in PROFILE_TYPES[asset.kind].model_fields
        }
        missing = [field for field, value in fields.items() if field != "name" and not value.strip()]
        if missing:
            draft = await _draft_profile(
                runtime,
                repo,
                context,
                scope,
                asset,
                {"fields": fields},
                key + ":draft",
                data["locale"],
                style=data["style"],
                ai_options=step_options,
            )
            suggestions = draft["fields"]
            if not isinstance(suggestions, Mapping):
                raise ValueError("ASSET_PROFILE_UNAVAILABLE")
            updated = service.revise(
                workspace_id=row.workspace_id,
                asset_id=asset.asset_id,
                expected_revision=asset.revision,
                change_note="asset.profile_completed",
                content={**asset.current_version.content, **{field: suggestions[field] for field in missing}},
            )
            data["source"] = updated.current_version_id
        return finish()
    redraw = data.get("redraw", False)
    if row.step == "reference" and adopted_image(asset) and not redraw:
        return finish()
    if row.step == "turnaround":
        artworks = character_artwork_for_versions(asset.versions, asset.current_version_id)
        if asset.kind != AssetKind.CHARACTER:
            raise ValueError("REFERENCE_REQUIRED")
        if not redraw and "character_turnaround" in artworks:
            return finish()
        if "image_generation" not in artworks:
            raise ValueError("REFERENCE_REQUIRED")
    images = await runtime.image_progress(context, row.project_id, [row.asset_id])
    latest = images.get(row.asset_id, {}).get(row.step) or {}
    state = latest.get("state")
    if data.get("task") and latest.get("taskId") != data["task"]:
        raise VersionConflict("ASSET_VERSION_CONFLICT")
    style_hash = hashlib.sha256(data["style"].encode()).hexdigest() if data["style"] else ""
    if redraw and not data.get("task") and state in ACTIVE_IMAGES:
        return "active", row.step, 10
    if (
        (not redraw or data.get("task"))
        and latest.get("source") == data["source"]
        and (latest.get("styleHash") or "") == style_hash
    ):
        if state in ACTIVE_IMAGES:
            data["task"] = latest["taskId"]
            return "active", row.step, 10
        if state == "succeeded" and latest.get("outputId"):
            if row.step == "reference" and "turnaround" in data["steps"]:
                updated = await adopt_image(
                    runtime, context, row.project_id, service, asset, latest["outputId"], asset.revision
                )
                data["source"] = updated.current_version_id
            return finish()
        if data.get("task"):
            raise ValueError("WAITING_STOPPED" if state == "waiting_stopped" else "IMAGE_FAILED")
    if row.step == "reference":
        task = await submit_reference(
            runtime,
            context,
            row.project_id,
            asset,
            data["style"],
            key + ":image",
            ai_options=step_options,
            expected_quote=expected_quote,
        )
    else:
        task = await _submit_character_derivative(
            runtime,
            context,
            row.project_id,
            asset,
            action="generateTurnaround",
            payload={
                "sourceVersionId": asset.current_version_id,
                "items": ["full-body front view", "full-body side view", "full-body back view"],
            },
            idempotency_key=key + ":image",
            style=data["style"],
            ai_options=step_options,
            expected_quote=expected_quote,
        )
    data["task"] = task.task_id
    return "active", row.step, 3


async def process_orders(runtime: AssetRuntime) -> None:
    orders = runtime.orders
    if orders is None:
        return
    while True:
        try:
            row = await asyncio.to_thread(orders.claim)
            if row is None:
                await asyncio.sleep(3)
                continue
            try:
                state, step, delay = await advance(runtime, row)
            except Exception as error:
                code = str(getattr(error, "code", error)).strip()
                if code in {"GENERATION_WORKSPACE_CONCURRENCY_LIMIT", "ASSET_PROFILE_IN_PROGRESS"}:
                    state, step, delay = "active", row.step, 20
                else:
                    row.data["reason"] = (
                        code
                        if code
                        in {
                            "REFERENCE_REQUIRED",
                            "WAITING_STOPPED",
                            "ASSET_VERSION_CONFLICT",
                            "VERSION_CONFLICT",
                            "GENERATION_INSUFFICIENT_CREDITS",
                            "GENERATION_QUOTE_CHANGED",
                            "ASSET_PROFILE_UNAVAILABLE",
                            "AI_DRAFT_OUTPUT_LIMIT",
                            "AI_DRAFT_TIMEOUT",
                            "IMAGE_FAILED",
                            "GENERATION_PROVIDER_SUBMISSION_UNAVAILABLE",
                            "ASSET_REUSE_NOT_AUTHORIZED",
                        }
                        else "PRODUCTION_FAILED"
                    )
                    state, step, delay = "failed", row.step, 0
                    logger.info("Asset production step ended: %s %s", row.step, type(error).__name__)
            await asyncio.to_thread(orders.checkpoint, row, state, step, delay)
        except Exception:
            logger.exception("Asset production queue is unavailable")
            await asyncio.sleep(10)
