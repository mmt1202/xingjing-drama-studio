from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from lib.ai_runtime import SEARCH_LIMITS, options_for
from lib.config.registry import PROVIDER_REGISTRY
from lib.config.resolver import ConfigResolver
from lib.config.text_models import OPENAI_SEARCH_LIMITS, text_model_controls
from lib.config.url_utils import is_official_openai_base_url
from lib.db import async_session_factory
from lib.db.models.custom_provider import CustomProvider, CustomProviderModel
from lib.pricing.types import PerToken
from lib.providers import PROVIDER_OPENAI
from server.xingjing_platform_persistence.persistence import ProjectRow

from .models import AiActionChoice, AiExecution, AiProfile, AiProfileRevision

TASKS = {
    "script": "text",
    "rewrite": "text",
    "episode_plan": "text",
    "director": "text",
    "storyboard": "text",
    "asset_description": "text",
    "overview": "text",
    "passage": "text",
    "style": "vision",
    "image": "image",
    "video": "video",
    "assistant": "assistant",
    "audio": "unavailable",
    "subtitles": "unavailable",
}
FIELDS = {"model", "thinking", "effort", "search", "searchStrength"}
media_catalog_loader: Callable[[str], Awaitable[list[dict]]] | None = None


class AiConfigurationError(ValueError):
    def __init__(self, code: str, status: int = 422, **details: Any):
        self.code, self.status, self.details = code, status, details
        super().__init__(code)


def digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _action_view(row: AiActionChoice) -> dict:
    return {"action": row.action, "target": row.target, "version": row.version, "options": row.options}


async def action_choices(workspace: str, project: str, actor: str) -> list[dict]:
    async with async_session_factory() as session:
        rows = await session.scalars(
            select(AiActionChoice).where(
                AiActionChoice.workspace_id == workspace,
                AiActionChoice.project_id == project,
                AiActionChoice.actor_id == actor,
            )
        )
        return [_action_view(row) for row in rows]


async def object_options(workspace: str, project: str, actor: str, action: str, target: str) -> dict:
    async with async_session_factory() as session:
        choice = await session.get(AiActionChoice, digest([workspace, project, actor, action, target]))
        return dict(choice.options) if choice else {}


async def save_action_choice(workspace: str, project: str, actor: str, body: dict, catalog: list[dict]) -> dict:
    action, target, expected = body.get("action"), body.get("target"), body.get("version")
    if (
        not isinstance(action, str)
        or action not in TASKS
        or not isinstance(target, str)
        or not 1 <= len(target) <= 1024
    ):
        raise AiConfigurationError("AI_OPTIONS_INVALID")
    if type(expected) is not int or expected < 0:
        raise AiConfigurationError("AI_OPTIONS_INVALID")
    options = validate_options(body.get("options"))
    if options:
        candidate = await resolved(workspace, project, action, options, catalog)
        if not candidate["enabled"]:
            raise AiConfigurationError("AI_CHANNEL_UNAVAILABLE")
        if candidate["issues"]:
            raise AiConfigurationError(candidate["issues"][0])
    identity = digest([workspace, project, actor, action, target])
    try:
        async with async_session_factory() as session, session.begin():
            if expected == 0:
                session.add(
                    AiActionChoice(
                        id=identity,
                        workspace_id=workspace,
                        project_id=project,
                        actor_id=actor,
                        action=action,
                        target=target,
                        version=1,
                        options=options,
                    )
                )
            else:
                saved = await session.scalar(
                    update(AiActionChoice)
                    .where(AiActionChoice.id == identity, AiActionChoice.version == expected)
                    .values(options=options, version=expected + 1)
                    .returning(AiActionChoice.id)
                )
                if saved is None:
                    raise AiConfigurationError("AI_SETTINGS_CONFLICT", 409)
    except IntegrityError as error:
        raise AiConfigurationError("AI_SETTINGS_CONFLICT", 409) from error
    return {"action": action, "target": target, "version": expected + 1, "options": options}


async def profile(workspace_id: str, project_id: str = "") -> AiProfile | None:
    async with async_session_factory() as session:
        return await session.scalar(
            select(AiProfile).where(
                AiProfile.workspace_id == workspace_id,
                AiProfile.project_id == project_id,
            )
        )


async def text_catalog(workspace_id: str) -> list[dict[str, Any]]:
    root = await profile(workspace_id)
    allowed = set(root.allowed_models if root else [])
    async with async_session_factory() as session:
        rows = (
            await session.execute(
                select(CustomProviderModel, CustomProvider)
                .join(
                    CustomProvider,
                    CustomProviderModel.provider_id == CustomProvider.id,
                )
                .where(CustomProviderModel.is_enabled.is_(True))
            )
        ).all()
    result = []
    for model, provider in rows:
        key = f"custom-{provider.id}/{model.model_id}"
        if key not in allowed or model.endpoint != "openai-chat" or not provider.api_key:
            continue
        deepseek = urlsplit(provider.base_url).hostname == "api.deepseek.com"
        capabilities = model.capability_overrides or {}
        controls = text_model_controls(provider.base_url, model.model_id)
        result.append(
            {
                "id": key,
                "provider": f"custom-{provider.id}",
                "providerLabel": provider.display_name,
                "model": model.model_id,
                "label": model.display_name,
                "media": "text",
                "vision": bool(capabilities.get("vision", False)),
                **controls.catalog_fields(),
                "assistant": deepseek and bool(controls.efforts),
                "pricing": {
                    "input": model.price_input,
                    "output": model.price_output,
                    "currency": model.currency,
                    "unit": model.price_unit,
                },
            }
        )
    result.extend(await _allowed_openai_text_models(allowed))
    return result


async def _allowed_openai_text_models(allowed: set[str]) -> list[dict[str, Any]]:
    """Expose configured text models explicitly granted to this workspace."""
    candidates = [
        (model_id, info)
        for model_id, info in PROVIDER_REGISTRY[PROVIDER_OPENAI].models.items()
        if f"{PROVIDER_OPENAI}/{model_id}" in allowed
        and info.media_type == "text"
        and "structured_output" in info.capabilities
        and not info.hidden
    ]
    if not candidates:
        return []
    config = await ConfigResolver(async_session_factory).provider_config(PROVIDER_OPENAI)
    base_url = config.get("base_url", "").strip()
    if (
        not config.get("api_key")
        or not is_official_openai_base_url(base_url)
        or (base_url and urlsplit(base_url).scheme != "https")
    ):
        return []
    return [
        {
            "id": f"{PROVIDER_OPENAI}/{model_id}",
            "provider": PROVIDER_OPENAI,
            "providerLabel": "OpenAI",
            "model": model_id,
            "label": info.display_name,
            "media": "text",
            "vision": "vision" in info.capabilities,
            **text_model_controls(base_url, model_id).catalog_fields(),
            "assistant": False,
            "pricing": {
                **info.pricing.rates[model_id],
                "currency": info.pricing.currency,
                "unit": "million_tokens",
            }
            if isinstance(info.pricing, PerToken) and model_id in info.pricing.rates
            else None,
        }
        for model_id, info in candidates
    ]


def defaults(task: str, catalog: list[dict[str, Any]]) -> dict[str, Any]:
    media = TASKS[task]
    candidates = [
        m
        for m in catalog
        if (m["media"] == media or media == "assistant" and m.get("assistant") or media == "vision" and m.get("vision"))
    ]
    preferred = next((m for m in candidates if m["model"] == "deepseek-v4-pro"), None)
    if preferred is None:
        preferred = next((m for m in candidates if m["model"] in {"gpt-image-2", "MiniMax-H3"}), None)
    if preferred is None:
        preferred = next(iter(candidates), None)
    efforts = preferred.get("efforts", []) if preferred else []
    effort = "high" if task in {"overview", "passage"} and "high" in efforts else next(reversed(efforts), "high")
    return {
        "model": preferred["id"] if preferred else "",
        "thinking": "on" if preferred and preferred.get("thinking") else "off",
        "effort": effort,
        "search": "off",
        "searchStrength": "standard",
    }


def validate_options(options: Any) -> dict[str, Any]:
    if not isinstance(options, dict) or set(options) - FIELDS:
        raise AiConfigurationError("AI_OPTIONS_INVALID")
    for field, values in {
        "thinking": {"on", "off"},
        "effort": {"low", "medium", "high", "xhigh", "max"},
        "search": {"off", "auto", "required"},
        "searchStrength": set(SEARCH_LIMITS),
    }.items():
        if field in options and (not isinstance(options[field], str) or options[field] not in values):
            raise AiConfigurationError("AI_OPTIONS_INVALID", field=field)
    if "model" in options and (not isinstance(options["model"], str) or len(options["model"]) > 300):
        raise AiConfigurationError("AI_OPTIONS_INVALID", field="model")
    return dict(options)


def bind_options(task: str, body: Any) -> None:
    """Validate an action's explicit options before its fingerprint is claimed."""
    from lib.ai_runtime import request_options

    if "aiOptions" in body:
        request_options.set({**request_options.get(), task: validate_options(body["aiOptions"])})
    elif options_for(task):
        body["aiOptions"] = validate_options(options_for(task))


def compatibility(task: str, config: dict, catalog: list[dict]) -> list[str]:
    selected = next((m for m in catalog if m["id"] == config["model"]), None)
    if TASKS[task] == "unavailable":
        return ["AI_CHANNEL_UNAVAILABLE"]
    if selected is None:
        return ["AI_MODEL_UNAVAILABLE"]
    media = TASKS[task]
    if media == "vision" and not selected.get("vision"):
        return ["AI_VISION_UNSUPPORTED"]
    if media == "assistant" and not selected.get("assistant"):
        return ["AI_CAPABILITY_UNSUPPORTED"]
    if media not in {"vision", "assistant"} and selected["media"] != media:
        return ["AI_CAPABILITY_UNSUPPORTED"]
    errors = []
    if config["thinking"] == "off" and selected.get("thinkingRequired"):
        errors.append("AI_THINKING_UNSUPPORTED")
    if config["thinking"] == "on" and (not selected.get("thinking") or config["effort"] not in selected["efforts"]):
        errors.append("AI_THINKING_UNSUPPORTED")
    if config["search"] != "off" and not selected.get("search"):
        errors.append("AI_SEARCH_UNSUPPORTED")
    return errors


async def resolved(
    workspace_id: str, project_id: str, task: object, options: dict | None = None, catalog: list[dict] | None = None
) -> dict[str, Any]:
    if not isinstance(task, str) or task not in TASKS:
        raise AiConfigurationError("AI_TASK_INVALID")
    models = (
        catalog
        if catalog is not None
        else [
            *await text_catalog(workspace_id),
            *(await media_catalog_loader(workspace_id) if media_catalog_loader else []),
        ]
    )
    root = await profile(workspace_id)
    project = await profile(workspace_id, project_id) if project_id else None
    return _resolve_profiles(task, options, models, root, project)


def _resolve_profiles(
    task: str, options: dict | None, models: list[dict], root: AiProfile | None, project: AiProfile | None
) -> dict[str, Any]:
    config = defaults(task, models)
    sources = dict.fromkeys(FIELDS, "default")
    for origin, values in (
        ("workspace", root.settings.get("tasks", {}).get(task, {}) if root else {}),
        ("project", project.settings.get("tasks", {}).get(task, {}) if project else {}),
        ("task", validate_options(options or {})),
    ):
        config.update(values)
        sources.update(dict.fromkeys(values, origin))
    selected = next((m for m in models if m["id"] == config["model"]), None)
    return {
        "taskKind": task,
        "config": config,
        "sources": sources,
        "enabled": bool(root and root.settings.get("enabled", True)),
        "workspaceVersion": root.version if root else 0,
        "projectVersion": project.version if project else 0,
        "model": selected,
        "issues": compatibility(task, config, models),
        "searchLimits": SEARCH_LIMITS[config["searchStrength"]],
        "hostedSearchLimits": OPENAI_SEARCH_LIMITS[config["searchStrength"]]
        if selected and selected.get("searchEngine") == "openai"
        else None,
        "pricing": selected.get("pricing") if selected else None,
    }


async def read_settings(workspace_id: str, project_id: str, catalog: list[dict]) -> dict:
    row = await profile(workspace_id, project_id)
    root = await profile(workspace_id) if project_id else row
    return {
        "version": row.version if row else 0,
        "overrides": row.settings.get("tasks", {}) if row else {},
        "enabled": bool(root and root.settings.get("enabled", True)),
        "tasks": {task: _resolve_profiles(task, None, catalog, root, row if project_id else None) for task in TASKS},
    }


async def save_settings(workspace_id: str, project_id: str, actor_id: str, body: object, catalog: list[dict]) -> dict:
    if (
        not isinstance(body, dict)
        or set(body) - {"version", "tasks", "enabled"}
        or type(body.get("version")) is not int
        or body["version"] < 0
    ):
        raise AiConfigurationError("AI_OPTIONS_INVALID")
    changes = body.get("tasks", {})
    if not isinstance(changes, dict) or set(changes) - set(TASKS):
        raise AiConfigurationError("AI_TASK_INVALID")
    current = await profile(workspace_id, project_id)
    tasks = dict(current.settings.get("tasks", {}) if current else {})
    for task, options in changes.items():
        if options is None:
            tasks.pop(task, None)
            continue
        values = validate_options(options)
        effective = await resolved(workspace_id, "" if project_id else project_id, task, catalog=catalog)
        base = defaults(task, catalog) if not project_id else effective["config"]
        errors = compatibility(task, {**base, **values}, catalog)
        if errors:
            raise AiConfigurationError(errors[0], taskKind=task)
        tasks[task] = values
    if "enabled" in body and (project_id or not isinstance(body["enabled"], bool)):
        raise AiConfigurationError("AI_OPTIONS_INVALID")
    try:
        async with async_session_factory() as session, session.begin():
            row = await session.scalar(
                select(AiProfile)
                .where(AiProfile.workspace_id == workspace_id, AiProfile.project_id == project_id)
                .with_for_update()
            )
            if (row.version if row else 0) != body["version"]:
                raise AiConfigurationError("AI_SETTINGS_CONFLICT", 409)
            version = body["version"] + 1
            settings = {
                "enabled": body.get("enabled", row.settings.get("enabled", True) if row else True),
                "tasks": tasks,
            }
            if row is None:
                row = AiProfile(
                    id=str(uuid4()),
                    workspace_id=workspace_id,
                    project_id=project_id,
                    version=version,
                    allowed_models=[],
                    updated_by=actor_id,
                    settings=settings,
                )
                session.add(row)
            else:
                changed = await session.scalar(
                    update(AiProfile)
                    .where(
                        AiProfile.id == row.id,
                        AiProfile.version == body["version"],
                    )
                    .values(settings=settings, version=version, updated_by=actor_id, updated_at=datetime.now(UTC))
                    .returning(AiProfile.id)
                )
                if changed is None:
                    raise AiConfigurationError("AI_SETTINGS_CONFLICT", 409)
            session.add(
                AiProfileRevision(
                    id=str(uuid4()), profile_id=row.id, version=version, settings=settings, actor_id=actor_id
                )
            )
    except IntegrityError as error:
        raise AiConfigurationError("AI_SETTINGS_CONFLICT", 409) from error
    return await read_settings(workspace_id, project_id, catalog)


async def resolve_execution(
    task_kind: str,
    project_id: str | None,
    *,
    options: dict | None = None,
    object_defaults: dict | None = None,
    request_key: str | None = None,
    preview: bool = False,
    existing_only: bool = False,
) -> dict | None:
    if not project_id:
        return None
    try:
        UUID(project_id)
    except ValueError:
        return None
    async with async_session_factory() as session:
        project = await session.get(ProjectRow, project_id)
    if project is None or project.deleted_at is not None:
        return None
    selected_options = validate_options(options if options is not None else options_for(task_kind))
    key = request_key or str(uuid4())
    fingerprint = digest({"task": task_kind, "options": selected_options})
    async with async_session_factory() as session:
        previous = await session.scalar(
            select(AiExecution).where(
                AiExecution.workspace_id == project.workspace_id,
                AiExecution.project_id == project_id,
                AiExecution.request_key == key,
            )
        )
    if previous:
        if previous.options_digest != fingerprint:
            raise AiConfigurationError("AI_REQUEST_CONFLICT", 409)
        return previous.snapshot
    if existing_only:
        return None
    effective_options = {**validate_options(object_defaults or {}), **selected_options}
    root = await profile(project.workspace_id)
    if root is None or not root.settings.get("enabled", True):
        if effective_options:
            raise AiConfigurationError("AI_CHANNEL_UNAVAILABLE")
        return None
    snapshot = await resolved(project.workspace_id, project_id, task_kind, effective_options)
    if snapshot["issues"]:
        raise AiConfigurationError(snapshot["issues"][0])
    if preview:
        return snapshot
    identity = str(uuid4())
    snapshot = {**snapshot, "id": identity, "createdAt": datetime.now(UTC).isoformat()}
    try:
        async with async_session_factory() as session, session.begin():
            session.add(
                AiExecution(
                    id=identity,
                    workspace_id=project.workspace_id,
                    project_id=project_id,
                    request_key=key,
                    task_kind=task_kind,
                    options_digest=fingerprint,
                    snapshot=snapshot,
                    status="prepared",
                    calls=[],
                )
            )
    except IntegrityError:
        return await resolve_execution(
            task_kind, project_id, options=selected_options, object_defaults=object_defaults, request_key=key
        )
    return snapshot


async def record_execution(
    snapshot: dict, *, call: dict | None = None, candidate: dict | None = None, status: str = "succeeded"
) -> None:
    if not snapshot.get("id"):
        return
    async with async_session_factory() as session, session.begin():
        row = await session.scalar(select(AiExecution).where(AiExecution.id == snapshot["id"]).with_for_update())
        if row is None:
            raise AiConfigurationError("AI_EXECUTION_NOT_FOUND", 404)
        if call is not None:
            row.calls = [*row.calls, call]
        if candidate is not None:
            row.candidate = candidate
        if row.status != "adopted":
            row.status = status
