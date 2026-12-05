"""Resolve the adopted artwork a shot can use and verify the exact media it will send."""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from server.xingjing_assets.character_artwork import ARTWORK_ADOPTED_NOTE, character_artwork_capability
from server.xingjing_assets.contracts import AssetKind
from server.xingjing_assets.visual_identity import identity_anchor
from server.xingjing_assets_persistence.repository import AssetRow, AssetVersionRow
from server.xingjing_generation.contracts import GenerationAssetReference, GenerationRequest
from server.xingjing_identity_context import TrustedWorkspaceContext

from .input_assets import GenerationInputResolver, catalog_artwork_versions

_REFERENCE = "image_generation"


@dataclass(frozen=True)
class _Artwork:
    version: AssetVersionRow
    kind: str
    basis: str
    name: str


def _direct_kind(asset: AssetRow, version: AssetVersionRow) -> str | None:
    if version.content.get("generatedMediaType") not in (None, "image") or not version.content.get("generatedAssetId"):
        return None
    return (
        (character_artwork_capability(version.content) or _REFERENCE)
        if asset.kind == AssetKind.CHARACTER
        else _REFERENCE
    )


async def _artworks(session: AsyncSession, asset: AssetRow, version: AssetVersionRow, basis: str) -> list[_Artwork]:
    choices = await catalog_artwork_versions(session, asset, version)
    # Early production records can point directly to an image without an adoption snapshot.
    direct = _direct_kind(asset, version)
    if direct and direct not in choices:
        choices[direct] = version
    return [_Artwork(item, kind, basis, asset.name) for kind, item in choices.items()]


async def shot_image_choice(
    sessions: async_sessionmaker[AsyncSession],
    resolver: GenerationInputResolver,
    context: TrustedWorkspaceContext,
    request: GenerationRequest,
    preferred_version: str | None,
    preferred_source: str | None = None,
    *,
    include_options: bool = False,
) -> dict[str, object]:
    bound = request.input_asset_references[0]
    result: dict[str, object] = {"id": bound.asset_id}
    preferred_locators: set[tuple[str, str]] = set()
    async with sessions() as session:
        key = (context.tenant_id, context.workspace_id, bound.asset_id)
        asset = await session.get(AssetRow, key)
        binding = await session.get(AssetVersionRow, (*key, bound.asset_version_id))
        if asset is None or binding is None:
            return {**result, "reason": "unavailable"}
        owned = asset.owner_project_id == request.project_id
        if owned:
            result.update(name=asset.name, boundVersion=binding.sequence)
        artwork = await _artworks(session, asset, binding, "bound")
        current = binding
        anchor = None
        if owned:
            if asset.current_version_id != binding.version_id:
                current = await session.get(AssetVersionRow, (*key, asset.current_version_id)) or binding
                artwork.extend(await _artworks(session, asset, current, "adopted"))
            anchor_id = identity_anchor(current.content)
            if anchor_id and anchor_id != asset.asset_id:
                anchor = await session.get(AssetRow, (*key[:2], anchor_id))
                if anchor and anchor.owner_project_id == asset.owner_project_id and anchor.kind == asset.kind:
                    anchor_version = await session.get(
                        AssetVersionRow, (*key[:2], anchor_id, anchor.current_version_id)
                    )
                    if anchor_version and not identity_anchor(anchor_version.content):
                        shared = await _artworks(session, anchor, anchor_version, "shared")
                        artwork = (
                            artwork + shared
                            if current.content.get("continuityImagePolicy") == "local"
                            else shared + artwork
                        )
                    else:
                        anchor = None
                else:
                    anchor = None

        if preferred_version:
            source = preferred_source or bound.asset_id
            offered = [
                item
                for item in artwork
                if item.version.asset_id == source and item.version.version_id == preferred_version
            ]
            if not offered and source == bound.asset_id and preferred_version == current.version_id:
                offered = [item for item in artwork if item.version.asset_id == source and item.kind == _REFERENCE][-1:]
            if not offered and owned and (source == asset.asset_id or (anchor and source == anchor.asset_id)):
                origin = anchor if anchor and source == anchor.asset_id else asset
                previous = await session.get(AssetVersionRow, (*key[:2], source, preferred_version))
                if (
                    previous
                    and previous.change_note == ARTWORK_ADOPTED_NOTE
                    and (kind := _direct_kind(origin, previous))
                ):
                    offered = [_Artwork(previous, kind, "historical", origin.name)]
            if not offered:
                return {**result, "reason": "changed"}
            preferred_locators = {(item.version.asset_id, item.version.version_id) for item in offered}
            artwork = offered + artwork if include_options else offered
        elif not include_options:
            artwork = [item for item in artwork if item.kind == _REFERENCE]

    reason = "missing"
    selected: dict[str, object] | None = None
    options: list[dict[str, object]] = []
    seen: set[tuple[str, str]] = set()
    for item in artwork:
        version = item.version
        locator = (version.asset_id, version.version_id)
        if locator in seen:
            continue
        seen.add(locator)
        selector = GenerationAssetReference(
            asset_id=version.asset_id, asset_version_id=version.version_id, asset_content_sha256=version.content_sha256
        )
        try:
            resolved = await resolver.resolve(
                context,
                request.project_id,
                request.model_copy(
                    update={"input_asset_ids": (version.asset_id,), "input_asset_references": (selector,)}
                ),
            )
        except ValueError as error:
            code = str(error)
            if code == "GENERATION_INPUT_ASSET_NOT_ACCESSIBLE":
                return {"id": bound.asset_id, "reason": "permission"}
            if code != "GENERATION_INPUT_ASSET_MEDIA_REQUIRED":
                reason = "unavailable"
                if code not in {"GENERATION_INPUT_ASSET_MEDIA_NOT_FOUND", "GENERATION_INPUT_ASSET_MEDIA_MISMATCH"}:
                    break
            if preferred_version and not options:
                break
            continue
        image = resolved.resolved_input_assets[0]
        if image.media_type != "image":
            continue
        option = {
            "version": version.sequence,
            "artworkKind": item.kind,
            "basis": item.basis,
            **({"sourceName": item.name} if version.asset_id != bound.asset_id else {}),
            "selection": {
                "id": bound.asset_id,
                "versionId": version.version_id,
                "digest": version.content_sha256,
                "mediaDigest": image.content_sha256,
                **({"sourceAssetId": version.asset_id} if version.asset_id != bound.asset_id else {}),
            },
            "sourceProject": image.source_project_id,
            "outputId": image.generated_asset_id,
        }
        if selected is None and (locator in preferred_locators if preferred_version else item.kind == _REFERENCE):
            selected = option
        if not include_options:
            break
        options.append(option)
    return {
        **result,
        **(selected or {"reason": reason if reason != "missing" or not preferred_version else "changed"}),
        **({"options": options} if include_options and options else {}),
    }
