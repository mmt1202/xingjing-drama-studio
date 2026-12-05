"""Creator-approved prompt and attachment fields used in production actions."""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable, Mapping

from server.xingjing_identity_context import TrustedWorkspaceContext

CREATIVE_REFERENCE_PREFIX = "creative-ref-"
_IDENTIFIER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


def creative_reference_ids(payload: Mapping[str, object]) -> tuple[str, ...]:
    values = payload.get("referenceIds", [])
    if (
        not isinstance(values, list)
        or len(values) > 8
        or any(not isinstance(value, str) or not _IDENTIFIER.fullmatch(value) for value in values)
        or len(set(values)) != len(values)
    ):
        raise ValueError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
    return tuple(values)


def approved_prompt(payload: Mapping[str, object]) -> str | None:
    value = payload.get("approvedPrompt")
    if "approvedPrompt" not in payload:
        return None
    if not isinstance(value, str) or not value.strip() or len(value) > 100_000:
        raise ValueError("GENERATION_REQUEST_INVALID")
    return value


def with_creative_direction(prompt: str, payload: Mapping[str, object]) -> str:
    direction = payload.get("creativeDirection", "")
    if not isinstance(direction, str) or len(direction) > 8000:
        raise ValueError("GENERATION_REQUEST_INVALID")
    if not direction.strip():
        return prompt
    return (
        f"{prompt}\n\nApply the creator's latest changes to the details they mention in this output. "
        "Preserve the other established details from the design and references."
        f"\nCreator's directions for this generation:\n{direction}"
    )


async def preview_creative_references(
    context: TrustedWorkspaceContext,
    project_id: str,
    reference_ids: tuple[str, ...],
    generated_image: Callable[[str], Awaitable[str]],
) -> list[dict[str, str]]:
    from server.xingjing_creative_assistant.references import get_reference

    result = []
    for reference_id in reference_ids:
        if reference_id.startswith(CREATIVE_REFERENCE_PREFIX):
            reference = await get_reference(context.workspace_id, project_id, context.actor_id, reference_id)
            if reference is None:
                raise ValueError("GENERATION_INPUT_ASSET_NOT_ACCESSIBLE")
            if reference.kind != "image":
                raise ValueError("CREATIVE_REFERENCE_MEDIA_UNSUPPORTED")
            name = reference.name
            role = "attachment"
        else:
            name = await generated_image(reference_id)
            role = "candidate"
        result.append({"id": reference_id, "name": name, "mediaType": "image", "role": role})
    return result
