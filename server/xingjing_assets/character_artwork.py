"""Read character artwork selections from immutable asset revisions."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, TypedDict

from .contracts import AssetVersion

CHARACTER_ARTWORK_FIELD = "characterArtwork"
CHARACTER_ARTWORK_CAPABILITIES = ("image_generation", "character_turnaround", "character_expressions")
ARTWORK_ADOPTED_NOTE = "asset.generation_output_adopted"
GENERATED_MEDIA_FIELDS = (
    "generatedAssetId",
    "generationTaskId",
    "generatedObjectKey",
    "generatedMediaType",
    "generatedContentSha256",
    "generatedSizeBytes",
    "generationMetadata",
)


class AdoptedArtwork(TypedDict):
    generatedAssetId: str
    versionId: str
    versionNo: int
    media: dict[str, Any]


def character_artwork_capability(content: Mapping[str, Any]) -> str | None:
    metadata = content.get("generationMetadata")
    capability = metadata.get("capability") if isinstance(metadata, dict) else None
    return capability if isinstance(capability, str) and capability in CHARACTER_ARTWORK_CAPABILITIES else None


def character_artwork_from_content(content: Mapping[str, Any]) -> dict[str, AdoptedArtwork] | None:
    snapshot = content.get(CHARACTER_ARTWORK_FIELD)
    if not isinstance(snapshot, dict):
        return None
    artworks: dict[str, AdoptedArtwork] = {}
    for capability in CHARACTER_ARTWORK_CAPABILITIES:
        slot = snapshot.get(capability)
        if not isinstance(slot, dict):
            continue
        output_id, version_id, sequence, media = (
            slot.get("generatedAssetId"),
            slot.get("versionId"),
            slot.get("versionNo"),
            slot.get("media"),
        )
        if (
            isinstance(output_id, str)
            and output_id
            and isinstance(version_id, str)
            and version_id
            and type(sequence) is int
            and sequence >= 1
            and isinstance(media, dict)
            and media.get("generatedAssetId") == output_id
            and media.get("generatedMediaType") == "image"
            and character_artwork_capability(media) == capability
        ):
            artworks[capability] = {
                "generatedAssetId": output_id,
                "versionId": version_id,
                "versionNo": sequence,
                "media": media,
            }
    return artworks


def character_artwork_for_versions(versions: Sequence[AssetVersion], version_id: str) -> dict[str, AdoptedArtwork]:
    """Recover explicit legacy adoptions on the lineage of the requested revision."""
    by_id = {version.version_id: version for version in versions}
    artworks: dict[str, AdoptedArtwork] = {}
    visited: set[str] = set()
    current = by_id.get(version_id)
    while current is not None and current.version_id not in visited:
        visited.add(current.version_id)
        snapshot = character_artwork_from_content(current.content)
        if snapshot is not None:
            return {**snapshot, **artworks}
        if current.change_note == ARTWORK_ADOPTED_NOTE:
            capability = character_artwork_capability(current.content)
            output_id = current.content.get("generatedAssetId")
            if (
                capability is not None
                and capability not in artworks
                and isinstance(output_id, str)
                and output_id
                and current.content.get("generatedMediaType") == "image"
            ):
                artworks[capability] = {
                    "generatedAssetId": output_id,
                    "versionId": current.version_id,
                    "versionNo": current.sequence,
                    "media": {
                        field: current.content[field] for field in GENERATED_MEDIA_FIELDS if field in current.content
                    },
                }
        current = by_id.get(current.derived_from_version_id) if current.derived_from_version_id else None
    return artworks
