from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from uuid import UUID

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from sqlalchemy import inspect, select

from lib.ai_runtime import authorized_assistant_project, request_options
from lib.db import async_session_factory
from lib.i18n import get_translator
from server.xingjing_identity_context import (
    PlatformSessionGateway,
    TrustedWorkspaceContext,
    TrustedWorkspaceContextResolver,
)
from server.xingjing_platform_persistence.persistence import ProjectRow

from .models import AiExecution
from .service import (
    TASKS,
    AiConfigurationError,
    action_choices,
    bind_options,
    read_settings,
    resolved,
    save_action_choice,
    save_settings,
    text_catalog,
    validate_options,
)

MediaCatalog = Callable[[TrustedWorkspaceContext], Awaitable[list[dict]]]


async def require_ai_context(
    request: Request, project_id: str = "", *, manage: bool = False
) -> TrustedWorkspaceContext:
    trusted = await TrustedWorkspaceContextResolver(PlatformSessionGateway())(request, project_id=project_id or None)
    expected = request.headers.get("X-Workspace-Id")
    if expected and expected != trusted.workspace_id:
        raise AiConfigurationError("AI_SCOPE_CHANGED", 409)
    permission = (
        ("project.manage" if manage else "project.view")
        if project_id
        else ("settings.manage" if manage else "settings.view")
    )
    if permission not in trusted.permissions:
        raise AiConfigurationError("PERMISSION_DENIED", 403)
    if project_id:
        async with async_session_factory() as session:
            project = await session.scalar(
                select(ProjectRow).where(
                    ProjectRow.id == project_id,
                    ProjectRow.tenant_id == trusted.tenant_id,
                    ProjectRow.workspace_id == trusted.workspace_id,
                    ProjectRow.deleted_at.is_(None),
                )
            )
        if project is None:
            raise AiConfigurationError("PROJECT_NOT_FOUND", 404)
    return trusted


async def bind_assistant_ai(request: Request, project_id: str, options: dict[str, str] | None = None) -> None:
    """Authorize platform model use for this turn, including clients inheriting all settings."""
    if options is not None:
        bind_options("assistant", {"aiOptions": options})
    if not request_options.get().get("assistant"):
        try:
            UUID(project_id)
        except ValueError:
            return
        async with async_session_factory() as session:
            connection = await session.connection()
            has_platform_projects = await connection.run_sync(
                lambda conn: inspect(conn).has_table(ProjectRow.__tablename__)
            )
            if not has_platform_projects:
                return
            formal_project = await session.scalar(select(ProjectRow.id).where(ProjectRow.id == project_id))
        if formal_project is None:
            return
    await require_ai_context(request, project_id)
    authorized_assistant_project.set(project_id)


def create_ai_router(media_catalog: MediaCatalog) -> APIRouter:
    router = APIRouter(prefix="/api/v1")

    async def catalog(trusted: TrustedWorkspaceContext):
        return [*await text_catalog(trusted.workspace_id), *await media_catalog(trusted)]

    async def body_object(request: Request):
        try:
            body = await request.json()
        except (ValueError, UnicodeDecodeError) as error:
            raise AiConfigurationError("AI_OPTIONS_INVALID") from error
        if not isinstance(body, dict):
            raise AiConfigurationError("AI_OPTIONS_INVALID")
        return body

    @router.get("/ai/catalog")
    async def get_catalog(request: Request):
        trusted = await require_ai_context(request, request.query_params.get("projectId", ""))
        return {"data": {"models": await catalog(trusted), "taskKinds": TASKS}}

    @router.get("/ai/settings")
    async def get_defaults(request: Request):
        trusted = await require_ai_context(request)
        return {"data": await read_settings(trusted.workspace_id, "", await catalog(trusted))}

    @router.put("/ai/settings")
    async def put_defaults(request: Request):
        trusted = await require_ai_context(request, manage=True)
        return {
            "data": await save_settings(
                trusted.workspace_id, "", trusted.actor_id, await body_object(request), await catalog(trusted)
            )
        }

    @router.get("/projects/{project_id}/ai-settings")
    async def get_project(request: Request, project_id: str):
        trusted = await require_ai_context(request, project_id)
        settings = await read_settings(trusted.workspace_id, project_id, await catalog(trusted))
        settings["actionChoices"] = await action_choices(trusted.workspace_id, project_id, trusted.actor_id)
        return {"data": settings}

    @router.put("/projects/{project_id}/ai-settings/action")
    async def put_action(request: Request, project_id: str):
        trusted = await require_ai_context(request, project_id)
        return {
            "data": await save_action_choice(
                trusted.workspace_id, project_id, trusted.actor_id, await body_object(request), await catalog(trusted)
            )
        }

    @router.put("/projects/{project_id}/ai-settings")
    async def put_project(request: Request, project_id: str):
        trusted = await require_ai_context(request, project_id, manage=True)
        return {
            "data": await save_settings(
                trusted.workspace_id, project_id, trusted.actor_id, await body_object(request), await catalog(trusted)
            )
        }

    @router.post("/projects/{project_id}/ai-config/resolve")
    async def preview(request: Request, project_id: str):
        trusted = await require_ai_context(request, project_id)
        body = await body_object(request)
        return {
            "data": await resolved(
                trusted.workspace_id,
                project_id,
                body.get("taskKind", "script"),
                body.get("aiOptions", {}),
                await catalog(trusted),
            )
        }

    @router.get("/projects/{project_id}/ai-executions")
    async def executions(request: Request, project_id: str):
        trusted = await require_ai_context(request, project_id)
        if "script.view" not in trusted.permissions:
            raise AiConfigurationError("PERMISSION_DENIED", 403)
        query = select(AiExecution).where(
            AiExecution.workspace_id == trusted.workspace_id,
            AiExecution.project_id == project_id,
        )
        if script_id := request.query_params.get("scriptId"):
            query = query.where(AiExecution.candidate["scriptId"].as_string() == script_id)
        if kind := request.query_params.get("taskKind"):
            if kind not in TASKS:
                raise AiConfigurationError("AI_TASK_INVALID")
            query = query.where(AiExecution.task_kind == kind)
        async with async_session_factory() as session:
            rows = (await session.scalars(query.order_by(AiExecution.created_at.desc()).limit(40))).all()
        return {
            "data": [
                {"aiExecution": row.snapshot, "status": row.status, "calls": row.calls, "candidate": row.candidate}
                for row in rows
            ]
        }

    return router


async def ai_error_handler(request: Request, error: Exception) -> JSONResponse:
    assert isinstance(error, AiConfigurationError)
    return JSONResponse(
        status_code=error.status,
        content={
            "error": {
                "code": error.code,
                "message": get_translator(request)(f"ai.{error.code}"),
                "details": error.details,
            }
        },
    )


class AiOptionsMiddleware:
    """Carry transient choices without trusting them for identity or permission checks."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        raw = dict(scope.get("headers", [])).get(b"x-ai-options", b"{}")
        try:
            if len(raw) > 16000:
                raise ValueError
            options = json.loads(raw)
            if not isinstance(options, dict) or set(options) - set(TASKS):
                raise ValueError
            for value in options.values():
                validate_options(value)
        except (ValueError, TypeError):
            response = await ai_error_handler(Request(scope), AiConfigurationError("AI_OPTIONS_INVALID"))
            return await response(scope, receive, send)
        token = request_options.set(options)
        project_token = authorized_assistant_project.set(None)
        try:
            await self.app(scope, receive, send)
        finally:
            authorized_assistant_project.reset(project_token)
            request_options.reset(token)
