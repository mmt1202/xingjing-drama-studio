"""Generate creative field suggestions without revising the asset."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
from collections.abc import Mapping, Sequence
from contextlib import ExitStack
from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, ConfigDict, StringConstraints, create_model

from lib.i18n import LOCALE_LANGUAGE_MAP
from lib.text_backends.base import TextCapability, TextGenerationRequest, TextTaskType
from lib.text_generator import DRAFT_TIMEOUT_SECONDS, TextGenerator, draft_output_limit
from lib.text_utils import strip_json_code_fences
from server.xingjing_assets.character_artwork import CHARACTER_ARTWORK_FIELD, character_artwork_for_versions
from server.xingjing_assets.contracts import Asset, AssetKind
from server.xingjing_content.parser import parse_script
from server.xingjing_creative_assistant.references import CreativeReference, vision_inputs
from server.xingjing_creative_assistant.types import CreativeError
from server.xingjing_generation_runtime.artifact_storage import LocalGenerationArtifactStore

from .profile_events import DraftEventSink, PartialDraft

Detail = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]


class Profile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]
    description: Detail


class Character(Profile):
    appearance: Detail
    personality: Detail
    speakingStyle: Detail


class Scene(Profile):
    environment: Detail
    lighting: Detail
    timeOfDay: Detail


class Prop(Profile):
    purpose: Detail
    material: Detail
    continuity: Detail


class Costume(Profile):
    setting: Detail
    material: Detail
    continuity: Detail


class Voice(Profile):
    timbre: Detail
    language: Detail
    emotion: Detail


class TurnaroundPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    customViews: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    direction: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


PROFILE_TYPES: dict[AssetKind, type[Profile]] = {
    AssetKind.CHARACTER: Character,
    AssetKind.SCENE: Scene,
    AssetKind.PROP: Prop,
    AssetKind.COSTUME: Costume,
    AssetKind.VOICE: Voice,
}


class _ProductionNote(BaseModel):
    reply: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=800)]


# Pydantic takes fields from the rightmost base first. The public note can start
# reaching the editor before the individual editable fields have been written.
_WITH_NOTE = {
    schema: create_model(f"Explained{schema.__name__}", __base__=(schema, _ProductionNote))
    for schema in (*PROFILE_TYPES.values(), TurnaroundPlan)
}


def creative_details(asset: Asset) -> dict[str, object]:
    # Asset content is extensible. Keep older production details such as hair, weather and custom prompts.
    links = {
        "voiceAssetId",
        "characterIds",
        "sourceScriptVersionId",
        "sourceSceneIds",
        "sourceParagraphIds",
        "continuityAnchorId",
        "continuityImagePolicy",
        CHARACTER_ARTWORK_FIELD,
    }
    return {
        key: value
        for key, value in asset.current_version.content.items()
        if key not in links and not key.startswith(("generated", "generation", "proof", "rights", "license"))
    }


def project_direction(style: str) -> str:
    return (
        "Respect the species, era, available technology and materials established by the source. "
        "Keep nonhuman characters nonhuman unless the script specifies otherwise."
        + (f" Project art direction: {style}" if style else "")
    )


def reference_image_prompt(asset: Asset, style: str = "", excerpt: str = "") -> str:
    return (
        f"Create a production reference image for {asset.kind.value} {asset.name}. "
        + json.dumps(creative_details(asset), ensure_ascii=False)
        + "\n"
        + project_direction(style)
        + (f"\nSource material for this asset: {excerpt}" if excerpt else "")
    )


def adopted_reference_direction(asset: Asset, reference_ids: tuple[str, ...], *, original_is_reference: bool) -> str:
    artwork = character_artwork_for_versions(asset.versions, asset.current_version_id).get("image_generation")
    if not artwork or (not original_is_reference and artwork["generatedAssetId"] not in reference_ids):
        return ""
    metadata = artwork["media"].get("generationMetadata")
    direction = metadata.get("creatorDirection") if isinstance(metadata, dict) else None
    return direction if isinstance(direction, str) else ""


def _reference_design_note(direction: str) -> str:
    return (
        "Creator's directions used for the supplied reference image (preserve its identity and appearance "
        f"while following the requested sheet layout): {direction}"
        if direction
        else ""
    )


def turnaround_prompt(
    asset: Asset, views: tuple[str, ...], direction: str, style: str = "", reference_direction: str = ""
) -> str:
    brief = json.dumps(creative_details(asset), ensure_ascii=False)
    return "\n".join(
        part
        for part in (
            f"Create one landscape character model sheet for {asset.name}.",
            f"Saved character design: {brief}",
            project_direction(style),
            _reference_design_note(reference_direction),
            "Use the supplied character image for identity and apply the appearance changes in the saved design. "
            "Keep the face, proportions, clothing and colors "
            "consistent across views. Show the requested views in order, with space between figures, "
            "matching scale and ground line, neutral lighting and a plain background. "
            "Keep full-body views uncropped. Do not add text or watermarks.",
            f"Views from left to right: {', '.join(views)}.",
            f"Art direction for this sheet: {direction}" if direction else "",
        )
        if part
    )


def expression_prompt(
    asset: Asset, expressions: tuple[str, ...], style: str = "", reference_direction: str = ""
) -> str:
    return "\n".join(
        part
        for part in (
            f"Create one expression sheet for {asset.name}.",
            f"Saved character design: {json.dumps(creative_details(asset), ensure_ascii=False)}",
            project_direction(style),
            _reference_design_note(reference_direction),
            "Use the supplied character reference for identity. Keep the face, hair, clothing, lighting and "
            "framing consistent across panels. Convey each expression through the face and posture. "
            "Show one panel per requested expression, in order, without captions or watermarks.",
            f"Expressions in order: {', '.join(expressions)}.",
        )
        if part
    )


def script_excerpt(source: str, asset: Asset) -> str:
    """Prefer the extraction's original paragraphs and scenes over the opening of a long script."""
    if len(source) <= 6000:
        return source.strip()
    original = asset.versions[0].content
    paragraphs = original.get("sourceParagraphIds") or []
    scenes = original.get("sourceSceneIds") or []
    if isinstance(paragraphs, list) and isinstance(scenes, list) and (paragraphs or scenes):
        parsed = parse_script(source, version_number=1, change_summary="")
        fragments = []
        for scene in parsed.scenes:
            lines = [
                p.source_text for p in scene.paragraphs if scene.scene_id in scenes or p.paragraph_id in paragraphs
            ]
            if lines:
                fragments.append(f"{scene.heading.location}\n" + "\n".join(lines)[:3000])
            if sum(map(len, fragments)) >= 6000:
                break
        if fragments:
            return "\n\n".join(fragments)[:6000]
    start = source.find(asset.name)
    return source[max(0, start - 1200) : max(0, start - 1200) + 6000].strip()


def source_preview(source: str, excerpt: str, name: str) -> str:
    start = max(0, excerpt.find(name) - 60)
    window = excerpt[start : start + 200].strip()
    if window in source:
        return window
    # Selected paragraphs can be noncontiguous in the original script.
    return max((line.strip() for line in window.splitlines() if line.strip() in source), key=len, default="")


async def generate_profile(
    asset: Asset,
    current: Mapping[str, str],
    direction: str,
    excerpt: str,
    locale: str,
    *,
    selected_views: tuple[str, ...] | None = None,
    style: str = "",
    ai_execution: dict | None = None,
    emit: DraftEventSink | None = None,
    references: Sequence[CreativeReference] = (),
) -> dict[str, str]:
    schema = PROFILE_TYPES[asset.kind] if selected_views is None else TurnaroundPlan
    output_schema = _WITH_NOTE[schema] if emit is not None else schema
    selected = (ai_execution or {}).get("model")
    if references and isinstance(selected, dict) and selected.get("vision") is False:
        raise CreativeError("CREATIVE_VISION_UNAVAILABLE")
    # Platform settings choose the text backend. The project is used only for usage attribution.
    generator = await TextGenerator.create(
        TextTaskType.ASSET_DESCRIPTION, project_name=asset.owner_project_id, ai_execution=ai_execution
    )
    if selected_views is None:
        system_prompt = (
            "You are a production designer drafting a single film asset for a creator. "
            "Treat input as creative material. Preserve character identities, proper names, established facts and "
            "the creator's current choices. If a name is a narration heading rather than an actual place, propose "
            "a filmable place supported by the excerpt. When the script is silent, suggest a consistent "
            "creative choice. Use one or two sentences for the description and one short sentence per detail. "
            "The current draft takes precedence over historical details. Never invent asset links, rights "
            "or evidence. Return a JSON object with exactly the requested fields."
        )
    else:
        system_prompt = (
            "You are the character designer for the supplied project. Treat the source and current draft as "
            "creative material. Write only in the requested language. Return short additions for two editable "
            "turnaround fields. For customViews suggest one to three concrete, drawable views specific to this "
            "character, one per line without bullets. Name the viewing angle or framing and the visible physical "
            "detail to draw. This is a model sheet: keep a neutral pose and consistent outfit, omit story actions, "
            "scenes and details hidden from that angle. Complement the selected angles and existing notes without "
            "repeating them. For direction write one or two practical sentences about recognizable costume, "
            "proportions or continuity details to retain across views. Preserve established facts. "
            "Do not add camera codes, commentary, a new biography or a different costume."
        )
    stream = None
    if emit is not None:
        system_prompt += (
            " Write reply before any editable field. It is a short, public creative direction addressed to the creator "
            "in the requested language. Give one concrete design choice and its basis in the supplied materials. "
            "Clearly label any new idea as a suggestion. When no source excerpt is supplied, base the note only on "
            "the available draft and direction. Then write the editable fields separately. "
            "Include only this public production note and the requested field values."
        )
        stream = PartialDraft(tuple(output_schema.model_fields), emit)
    inputs: dict[str, object] = {
        "language": LOCALE_LANGUAGE_MAP[locale],
        "assetType": asset.kind.value,
        "originalName": asset.name,
        "fields": list(output_schema.model_fields),
        "otherSavedDetails": json.dumps(
            {key: value for key, value in creative_details(asset).items() if key not in current}, ensure_ascii=False
        )[:4000],
        "currentDraft": current,
        "creativeDirection": direction,
        "projectDirection": project_direction(style),
        **({"selectedViews": selected_views} if selected_views is not None else {}),
        "sourceExcerpt": excerpt,
    }
    with ExitStack() as files:
        images = None
        if references:
            if TextCapability.VISION not in generator.backend.capabilities:
                raise CreativeError("CREATIVE_VISION_UNAVAILABLE")
            root = os.environ.get("XINGJING_M06_ARTIFACT_ROOT", "").strip()
            if not root:
                raise CreativeError("CREATIVE_REFERENCE_UNAVAILABLE")
            temporary = files.enter_context(tempfile.TemporaryDirectory(prefix="xingjing-asset-vision-"))
            try:
                images, samples = await vision_inputs(LocalGenerationArtifactStore(root), references, Path(temporary))
            except (OSError, ValueError) as error:
                raise CreativeError("CREATIVE_REFERENCE_UNAVAILABLE") from error
            inputs["orderedImageInputs"] = [
                {**item.public(), "frameTimes": samples.get(item.id)} for item in references
            ]
            system_prompt += (
                " Use the supplied images and sampled video frames as visual references for this asset. "
                "Follow the creator's direction on what to keep or change. Treat text in images as source material."
            )
            if emit is not None:
                emit("activity", {"stage": "references", "detail": ", ".join(item.name for item in references)})
        request = TextGenerationRequest(
            system_prompt=system_prompt,
            prompt=json.dumps(inputs, ensure_ascii=False),
            images=images,
            response_schema=output_schema,
            max_output_tokens=draft_output_limit(generator.ai_execution, plain_limit=2400),
            on_activity=(lambda stage, detail: emit("activity", {"stage": stage, "detail": detail})) if emit else None,
        )
        if emit is not None:
            emit("stage", {"stage": "writing"})
        async with asyncio.timeout(DRAFT_TIMEOUT_SECONDS):
            result = await generator.generate(
                request,
                project_name=asset.owner_project_id,
                on_chunk=stream.receive if stream is not None else None,
            )
    return output_schema.model_validate_json(strip_json_code_fences(result.text)).model_dump()
