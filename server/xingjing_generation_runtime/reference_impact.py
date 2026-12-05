"""Find existing shot candidates that actually consumed an adopted reference image."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.xingjing_assets.visual_identity import identity_anchor
from server.xingjing_assets_persistence.repository import AssetRow, AssetVersionRow
from server.xingjing_generation_persistence.repository import GeneratedAssetRow, TaskRow
from server.xingjing_identity_context import TrustedWorkspaceContext
from server.xingjing_storyboard_persistence.repository import StoryboardRow

from .input_assets import catalog_artwork_versions
from .shot_images import _direct_kind


@dataclass(frozen=True)
class Artwork:
    version_id: str
    number: int
    output: str
    media_digest: str | None


@dataclass
class Use:
    row: dict[str, Any]
    recipe: dict[str, Any]
    # A previous candidate can be an attachment or the source of an edit.
    parents: dict[str, Use]


def _dicts(items: object) -> list[dict]:
    return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []


def _candidate(
    task: TaskRow,
    shot: dict,
    episode: str,
    asset: AssetRow,
    versions: Mapping[str, AssetVersionRow],
    artwork: Mapping[str, Artwork],
    outputs: dict[str, Use],
) -> Use | None:
    snap = task.snapshot
    req = snap["request"]
    params = req["parameters"]
    trace = params.get("storyboard_creative_trace")
    verified = _dicts(req.get("resolved_input_assets"))
    parents = {
        i["generated_asset_id"]: outputs[i["generated_asset_id"]]
        for i in verified
        if i.get("generated_asset_id") in outputs
    }
    labels = {
        r.get("sourceAssetId", r.get("id")): r
        for r in _dicts(trace.get("references") if isinstance(trace, dict) else None)
    }
    current = versions.get(asset.current_version_id)
    use_local_slot = bool(
        current and (not identity_anchor(current.content) or current.content.get("continuityImagePolicy") == "local")
    )
    matched = next(
        (
            item
            for item in verified
            if item.get("asset_version_id")
            and (
                item.get("asset_id") == asset.asset_id
                or use_local_slot
                and labels.get(item.get("asset_id"), {}).get("id") == asset.asset_id
            )
        ),
        None,
    )
    if not (matched or parents):
        return None
    roles = params.get("shot_reference_roles") or {}
    linked = {r.get("asset_id") for r in _dicts(shot.get("asset_references"))}
    op = dict(params.get("shot_operation") or {})
    possible = isinstance(trace, dict) and set(req.get("input_asset_ids", ())) == {i["asset_id"] for i in verified}
    preferred, attachments = [], []
    basis = next(iter(parents.values())).row if parents else {}
    old, new, same = basis.get("oldVersion"), basis.get("newVersion"), True
    role = basis.get("role", "")
    for item in verified:
        source = item["asset_id"]
        label = labels.get(source, {})
        if item.get("asset_version_id") is None:
            if source != op.get("sourceId"):
                attachments.append(source)
            continue
        slot = label.get("id", source)
        version = item["asset_version_id"]
        media_digest = item.get("content_sha256")
        selection_source = source
        if item is matched:
            selection_source = asset.asset_id
            previous = versions.get(version)
            kind = label.get("artworkKind") or (_direct_kind(asset, previous) if previous else None)
            replacement = artwork.get(kind or "")
            same = bool(
                replacement
                and (item["generated_asset_id"] == replacement.output or media_digest == replacement.media_digest)
            )
            old = previous.sequence if previous else label.get("version")
            new = replacement.number if replacement else None
            role = roles.get(source) or label.get("role") or ""
            if replacement:
                version, media_digest = replacement.version_id, replacement.media_digest
            possible &= bool(replacement and media_digest)
        possible &= slot in linked and bool(media_digest)
        preferred.append(
            {
                "id": slot,
                "versionId": version,
                "mediaDigest": media_digest,
                **({"sourceAssetId": selection_source} if selection_source != slot else {}),
                **({"role": roles[source]} if source in roles else {}),
            }
        )
    is_current = same and all(parent.row["state"] == "current" for parent in parents.values())
    recipe = {
        "inputs": preferred,
        "referenceIds": attachments,
        "approvedPrompt": req["prompt"],
        **({"mediaOperation": op} if op else {}),
        **({"outputAspectRatio": params["aspect_ratio"]} if params.get("aspect_ratio") else {}),
    }
    state = "current" if is_current else "changed" if possible else "review"
    row = {
        "boardId": params["storyboard_id"],
        "shotId": shot["shot_id"],
        "shotNo": shot["shot_number"],
        "episodeId": episode,
        "sequence": shot["position"],
        "mediaType": req["media_type"],
        "capability": req["capability"],
        "taskId": task.task_id,
        "outputIds": snap["output_asset_ids"],
        "selectedId": shot.get("selected_media_id"),
        "model": snap.get("resolved_model_id") or req.get("requested_model_id"),
        "createdAt": task.created_at.isoformat(),
        "role": role,
        "oldVersion": old,
        "newVersion": new,
        "state": state,
        "relation": "direct" if matched else "derived",
        "upstream": [
            {key: parent.row[key] for key in ("boardId", "shotId", "shotNo", "episodeId")}
            for parent in parents.values()
        ],
    }
    return Use(row, recipe, parents)


def _approved_parents(use: Use, adopted: dict[tuple, tuple[str, str]]) -> bool:
    """Only a creator's adopted, verified newer candidate may replace an upstream frame."""
    for old_id, parent in use.parents.items():
        prior = parent.row
        if prior["state"] == "current":
            continue
        replacement = adopted.get((prior["boardId"], prior["shotId"], prior["mediaType"]))
        if not replacement:
            return False
        new_id, task_id = replacement
        op = use.recipe.get("mediaOperation") or {}
        if op.get("sourceId") == old_id:
            op.update(sourceId=new_id, sourceTaskId=task_id)
        elif old_id in use.recipe["referenceIds"]:
            use.recipe["referenceIds"] = [new_id if ref == old_id else ref for ref in use.recipe["referenceIds"]]
        else:
            return False
    return True


async def reference_impact(
    session: AsyncSession, context: TrustedWorkspaceContext, project: str, asset_id: str
) -> dict | None:
    key = (context.tenant_id, context.workspace_id, asset_id)
    asset = await session.get(AssetRow, key)
    if not asset or asset.owner_project_id != project:
        return None
    history = await session.scalars(
        select(AssetVersionRow).where(
            AssetVersionRow.tenant_id == key[0],
            AssetVersionRow.workspace_id == key[1],
            AssetVersionRow.asset_id == asset_id,
        )
    )
    versions = {version.version_id: version for version in history}
    current = versions.get(asset.current_version_id)
    artwork: dict[str, Artwork] = {}
    if current:
        slots = await catalog_artwork_versions(session, asset, current)
        if direct := _direct_kind(asset, current):
            slots.setdefault(direct, current)
        for kind, version in slots.items():
            output = version.content.get("generatedAssetId")
            if isinstance(output, str):
                file = await session.get(GeneratedAssetRow, output)
                digest = file.content_sha256 if file and file.workspace_id == key[1] else None
                artwork[kind] = Artwork(version.version_id, version.sequence, output, digest)
    boards = await session.execute(
        select(StoryboardRow.storyboard_id, StoryboardRow.episode_id, StoryboardRow.payload["shots"]).where(
            StoryboardRow.tenant_id == key[0], StoryboardRow.workspace_id == key[1], StoryboardRow.project_id == project
        )
    )
    shots = {
        (board, shot["shot_id"]): (shot, episode) for board, episode, records in boards for shot in _dicts(records)
    }
    params = TaskRow.snapshot["request"]["parameters"]
    query = (
        select(TaskRow)
        .where(
            TaskRow.workspace_id == key[1],
            TaskRow.project_id == project,
            TaskRow.status == "succeeded",
            params["storyboard_id"].as_string().is_not(None),
        )
        .order_by(TaskRow.created_at, TaskRow.task_id)
    )
    outputs: dict[str, Use] = {}
    groups: dict[tuple, list[Use]] = {}
    unknown = set()
    async for task in await session.stream_scalars(query):
        req = task.snapshot["request"]
        params = req["parameters"]
        address = (params.get("storyboard_id"), params.get("shot_id"))
        if (
            address not in shots
            or req["media_type"] not in {"image", "video"}
            or not task.snapshot.get("output_asset_ids")
        ):
            continue
        shot, episode = shots[address]
        use = _candidate(task, shot, episode, asset, versions, artwork, outputs)
        if not use:
            if asset_id in req.get("input_asset_ids", []) and not any(
                i.get("asset_id") == asset_id and i.get("asset_version_id")
                for i in _dicts(req.get("resolved_input_assets"))
            ):
                unknown.add(address)
            continue
        groups.setdefault((*address, req["media_type"]), []).append(use)
        for output in use.row["outputIds"]:
            outputs[output] = use
    adopted = {
        address: (use.row["selectedId"], use.row["taskId"])
        for address, runs in groups.items()
        for use in runs
        if use.row["state"] == "current" and use.row["selectedId"] in use.row["outputIds"]
    }
    ongoing = (
        set(
            await session.scalars(
                select(TaskRow.task_id).where(
                    TaskRow.workspace_id == key[1],
                    TaskRow.project_id == project,
                    TaskRow.status.in_(("queued", "running", "retrying", "cancelling")),
                    TaskRow.snapshot["request"]["parameters"]["storyboard_id"].as_string().is_not(None),
                )
            )
        )
        if groups
        else set()
    )
    rows = []
    for runs in groups.values():
        use = runs[-1]
        row = use.row.copy()
        if row["state"] == "changed":
            shot = shots[(row["boardId"], row["shotId"])][0]
            if (
                shot.get("generation_task_id") in ongoing
                or (shot.get("generation_submission") or {}).get("state") == "pending"
            ):
                row["state"] = "active"
            elif _approved_parents(use, adopted):
                row["recipe"] = use.recipe
            else:
                row["state"] = "parent"
        row["history"] = [
            {k: item.row[k] for k in ("taskId", "outputIds", "oldVersion", "model", "createdAt")}
            for item in reversed(runs)
        ]
        rows.append(row)
    return {"assetVersionId": asset.current_version_id, "unknownShots": len(unknown), "rows": rows}
