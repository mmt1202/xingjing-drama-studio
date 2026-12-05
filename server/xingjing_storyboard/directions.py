from __future__ import annotations

from collections.abc import Iterable
from typing import TYPE_CHECKING, Annotated, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

if TYPE_CHECKING:
    from .models import Shot

Text = Annotated[str, Field(min_length=1, max_length=600)]
Instruction = Annotated[str, Field(min_length=1, max_length=6000)]


class SourceCue(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    paragraphId: Text
    quote: Text
    visibleCue: Text


class ReferencePurpose(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    assetId: Text
    purpose: Text


class ShotDirections(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    audience: Text
    evidence: tuple[SourceCue, ...] = Field(min_length=1, max_length=8)
    references: tuple[ReferencePurpose, ...] = Field(max_length=64)
    image: Instruction
    video: Instruction
    audio: Instruction

    @model_validator(mode="after")
    def separate_instructions(self) -> Self:
        if len({self.image, self.video, self.audio}) < 3:
            raise ValueError("Each medium needs its own instruction")
        if len({reference.assetId for reference in self.references}) != len(self.references):
            raise ValueError("Repeated reference purpose")
        return self


def production_prompt(shot: Shot, media_type: str, reference_ids: Iterable[str] = ()) -> str:
    """Build the input for the requested medium from the shot and the selected physical references."""
    if media_type not in {"image", "video", "audio"}:
        raise ValueError("Unsupported shot medium")
    directions = shot.production_directions
    if not shot.prompt.strip() and directions is None:
        return ""
    if media_type == "image":
        brief = (
            "Compose one still keyframe. Use the requested framing. When a specific physical detail carries the story "
            "beat, give its shape enough space and local contrast to read at viewing size. Preserve intentional concealment."
        )
        specification = f"Framing: {shot.shot_size}" if shot.shot_size else ""
        instruction = directions.image if directions else ""
    elif media_type == "video":
        brief = "Stage a continuous shot. Establish the opening frame, order the movement, then settle on the cut."
        specification = " · ".join(
            filter(None, [f"{shot.duration_ms / 1000:g} s", shot.shot_size, shot.camera_movement])
        )
        instruction = directions.video if directions else ""
    else:
        brief = "Plan the audible performance, pauses and ambience. Keep the supplied dialogue verbatim."
        specification = f"{shot.duration_ms / 1000:g} s"
        instruction = directions.audio if directions else ""
    parts = [brief, specification, shot.prompt.strip(), instruction]
    if directions and media_type != "audio":
        parts.extend(cue.visibleCue for cue in directions.evidence)
        for index, ref in enumerate(dict.fromkeys(reference_ids), 1):
            purpose = next((item.purpose for item in directions.references if item.assetId == ref), "")
            if purpose:
                parts.append(f"Reference {index}: {purpose}")
    if media_type == "audio" and shot.dialogue.strip():
        parts.append(shot.dialogue)
    return "\n\n".join(part for part in parts if part)
