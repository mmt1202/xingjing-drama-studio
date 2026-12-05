"""Immutable source and edit scope for a storyboard production request."""

from __future__ import annotations

from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints, model_validator

from .contracts import GenerationRequest

SourceId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")]
Coordinate = Annotated[int, Field(strict=True, ge=0, le=10000)]
TimeMs = Annotated[int, Field(strict=True, ge=0, le=86_400_000)]


class ShotMediaOperation(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")
    kind: Literal["variant", "region", "first_frame", "first_last", "extend", "replacement"]
    sourceId: SourceId | None = None
    sourceTaskId: SourceId | None = None
    rectangle: tuple[Coordinate, Coordinate, Coordinate, Coordinate] | None = None
    startMs: TimeMs | None = None
    endMs: TimeMs | None = None
    reviewNoteId: SourceId | None = None
    reviewAtMs: TimeMs | None = None
    renderDurationMs: Annotated[int, Field(strict=True, gt=0, le=180_000)] | None = None
    preserve: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""

    @model_validator(mode="after")
    def validate_scope(self) -> Self:
        if (
            self.kind not in {"first_frame", "first_last"}
            and not self.sourceId
            or self.sourceTaskId
            and not self.sourceId
        ):
            raise ValueError("GENERATION_INPUT_REQUIRED")
        if self.kind == "region":
            if (
                self.rectangle is None
                or self.rectangle[0] >= self.rectangle[2]
                or self.rectangle[1] >= self.rectangle[3]
            ):
                raise ValueError("GENERATION_EDIT_REGION_INVALID")
        elif self.rectangle is not None:
            raise ValueError("GENERATION_EDIT_REGION_INVALID")
        if self.kind == "replacement":
            if self.startMs is None or self.endMs is None or self.endMs <= self.startMs:
                raise ValueError("GENERATION_EDIT_INTERVAL_INVALID")
            if (self.reviewNoteId is None) != (self.reviewAtMs is None) or (
                self.reviewAtMs is not None and not self.startMs <= self.reviewAtMs <= self.endMs
            ):
                raise ValueError("GENERATION_EDIT_INTERVAL_INVALID")
        elif any(
            value is not None
            for value in (self.startMs, self.endMs, self.renderDurationMs, self.reviewNoteId, self.reviewAtMs)
        ):
            raise ValueError("GENERATION_EDIT_INTERVAL_INVALID")
        return self

    @property
    def capability(self) -> str:
        return {
            "variant": "image_edit",
            "region": "image_edit",
            "first_frame": "image_to_video",
            "first_last": "first_last_video",
            "extend": "video_extend",
            "replacement": "video_generation",
        }[self.kind]

    @property
    def source_media(self) -> str:
        return "video" if self.kind in {"extend", "replacement"} else "image"

    def payload(self) -> dict[str, JsonValue]:
        return self.model_dump(mode="json", exclude_none=True, exclude_defaults=True)


def ordered_inputs(assets: list[str], attachments: list[str], operation: ShotMediaOperation | None) -> tuple[str, ...]:
    inputs = list(dict.fromkeys([*assets, *attachments]))
    if operation and operation.sourceId:
        inputs = [item for item in inputs if item != operation.sourceId]
        if operation.kind != "replacement":
            inputs.insert(0, operation.sourceId)
    return tuple(inputs)


def shot_model_prompt(request: GenerationRequest) -> str:
    """Bind the creator's usage notes to the actual ordered media attachments."""
    roles = request.parameters.get("shot_reference_roles")
    lines = [request.prompt]
    if isinstance(roles, dict):
        for index, source in enumerate(request.input_asset_ids, 1):
            purpose = roles.get(source)
            if isinstance(purpose, str) and purpose:
                instructions = {
                    "identity": "match this character's identity and facial features",
                    "wardrobe": "use the clothing only",
                    "expression": "use the facial expression only; follow the shot for identity, costume and framing",
                    "environment": "match the environment and lighting",
                    "appearance": "match the shape, material and appearance",
                    "layout": "preserve spatial layout, landmarks and proportions; use the shot's lighting, time and set dressing",
                    "composition": "use the framing and composition",
                    "motion": "use the movement only",
                    "firstFrame": "use as the first frame",
                    "lastFrame": "use as the last frame",
                    "instruction": "use as visual direction",
                }
                lines.append(f"Reference {index}: {instructions.get(purpose, purpose)}")
    operation = request.parameters.get("shot_operation")
    if isinstance(operation, dict) and operation.get("preserve"):
        lines.append(f"Preserve: {operation['preserve']}")
    return "\n".join(lines)
