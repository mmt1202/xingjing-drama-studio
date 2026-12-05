from .contracts import Asset, AssetKind
from .speaker_labels import joint_speaker_names


def extracted_joint_speakers(asset: Asset) -> tuple[str, ...]:
    """Recognize old character rows created from a joint line of dialogue."""
    if asset.kind is not AssetKind.CHARACTER or asset.source.source_type != "frozen_script":
        return ()
    original = asset.versions[0].content
    if not original.get("sourceParagraphIds") or "script-extracted" not in (original.get("tags") or []):
        return ()
    return joint_speaker_names(asset.name)
