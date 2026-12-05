"""Creator-visible request inputs, without routing credentials or binary media."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Literal, NotRequired, TypedDict

from .contracts import GenerationRequest

TraceSetting = str | int | float | bool | list[str]
TraceKind = Literal["text", "image", "video", "audio"]
TraceStage = Literal["platform", "adapter"]


class CreativeTrace(TypedDict):
    kind: TraceKind
    stage: TraceStage
    prompt: str
    systemPrompt: NotRequired[str]
    negativePrompt: NotRequired[str]
    effectivePrompt: NotRequired[str]
    settings: dict[str, TraceSetting]
    references: list[dict[str, object]]
    sources: list[str]
    continuity: NotRequired[list[dict[str, object]]]
    responseSchema: NotRequired[dict[str, object]]
    edit: NotRequired[dict[str, object]]


_CREATIVE_MEDIA_FIELDS = {
    "aspect_ratio",
    "duration_ms",
    "duration_seconds",
    "generate_audio",
    "image_size",
    "resolution",
}

_RATIO = re.compile(r"(?<![0-9])(?:9:16|16:9|1:1|4:3|3:4|21:9)(?![0-9])")


def aspect_ratio_conflict(prompt: str, actual: object) -> dict[str, object] | None:
    ratios = list(dict.fromkeys(_RATIO.findall(prompt)))
    if isinstance(actual, str) and actual != "adaptive" and any(ratio != actual for ratio in ratios):
        return {"outputRatio": actual, "promptRatios": ratios}
    return None


def creative_trace(
    kind: TraceKind,
    prompt: str,
    *,
    settings: Mapping[str, TraceSetting] | None = None,
    references: Sequence[Mapping[str, object]] = (),
    sources: Sequence[str] = (),
) -> CreativeTrace:
    return {
        "kind": kind,
        "stage": "platform",
        "prompt": prompt,
        "settings": dict(settings or {}),
        "references": [
            {
                key: item[key]
                for key in (
                    "id",
                    "name",
                    "mediaType",
                    "role",
                    "versionId",
                    "version",
                    "artworkKind",
                    "sourceAssetId",
                    "sourceName",
                )
                if isinstance(item.get(key), (str, int))
            }
            for item in references
        ],
        "sources": list(sources),
    }


def media_creative_trace(
    request: GenerationRequest,
    *,
    references: Sequence[Mapping[str, object]] = (),
    sources: Sequence[str] = (),
) -> CreativeTrace:
    settings: dict[str, TraceSetting] = {
        key: value
        for key, value in request.provider_parameters().items()
        if key in _CREATIVE_MEDIA_FIELDS and isinstance(value, (str, int, float, bool))
    }
    trace = creative_trace(
        "video" if request.media_type.value == "video" else "image",
        request.prompt,
        settings=settings,
        references=references,
        sources=sources,
    )
    negative = request.parameters.get("negative_prompt")
    if isinstance(negative, str) and negative:
        trace["negativePrompt"] = negative
    return trace
