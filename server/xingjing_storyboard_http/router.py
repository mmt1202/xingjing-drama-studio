# pyright: reportMissingImports=false, reportAttributeAccessIssue=false, reportArgumentType=false, reportGeneralTypeIssues=false, reportUnnecessaryIsInstance=false
from __future__ import annotations

import asyncio
import hashlib
import inspect
import json
import re
import uuid
from collections.abc import Callable, Coroutine, Mapping, Sequence
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from fastapi.routing import APIRoute
from pydantic import JsonValue, ValidationError
from sqlalchemy.exc import SQLAlchemyError

from lib.i18n import get_translator
from server.xingjing_assets.visual_identity import identity_matches, identity_name
from server.xingjing_generation import GenerationRequest, GenerationTask, MediaType, TaskStatus
from server.xingjing_generation.contracts import GenerationAssetReference, read_expected_quote
from server.xingjing_generation.creative_trace import CreativeTrace, aspect_ratio_conflict, media_creative_trace
from server.xingjing_generation.shot_operations import ShotMediaOperation, ordered_inputs
from server.xingjing_generation_persistence.repository import TaskScopeNotFound
from server.xingjing_generation_runtime import GenerationRuntimeUnavailable
from server.xingjing_generation_runtime.creative_inputs import (
    approved_prompt,
    creative_reference_ids,
    preview_creative_references,
    with_creative_direction,
)
from server.xingjing_identity_context import TrustedWorkspaceContext
from server.xingjing_storyboard.canvas import SaveCanvas
from server.xingjing_storyboard.continuity import EffectiveFrom, with_continuity
from server.xingjing_storyboard.directions import production_prompt as director_prompt
from server.xingjing_storyboard.errors import (
    ContractViolation,
    IdempotencyConflict,
    PermissionDenied,
    StoryboardError,
    StoryboardNotFound,
    VersionConflict,
)
from server.xingjing_storyboard.exchange import ExportFormat, import_shots
from server.xingjing_storyboard.models import AssetKind, AssetReference, Shot, Storyboard, StoryboardStatus
from server.xingjing_storyboard.ports import AuditEvent
from server.xingjing_storyboard.service import AccessContext, ShotEdit, SmartDraftResult, shot_generation_references
from server.xingjing_storyboard_persistence.candidate_review import CandidateNote, review_scope

from .dependencies import ProjectScopeAuthorizer, StoryboardHttpDependencies
from .projection import project_shot

_configured_dependencies: StoryboardHttpDependencies | None = None

_GENERATION_ADMISSION_REJECTIONS = frozenset(
    {
        "BUDGET_SOURCE_INVALID",
        "GENERATION_QUOTE_CHANGED",
        "GENERATION_PROVIDER_SUBMISSION_UNAVAILABLE",
        "GENERATION_BILLING_POLICY_UNAVAILABLE",
        "MODEL_ROUTE_CONTROL_UNAVAILABLE",
        "MODEL_ROUTE_UNAVAILABLE",
        "MODEL_FALLBACK_NOT_ALLOWED",
        "MODEL_PROVIDER_ADAPTER_UNAVAILABLE",
        "PROJECT_MODEL_UNAVAILABLE",
        "PROJECT_NOT_FOUND",
        "GENERATION_INPUT_ASSET_NOT_ACCESSIBLE",
        "GENERATION_INPUT_ASSET_VERSION_REQUIRED",
        "GENERATION_INPUT_ASSET_VERSION_NOT_FOUND",
        "GENERATION_INPUT_ASSET_CONTENT_MISMATCH",
        "GENERATION_INPUT_ASSET_MEDIA_REQUIRED",
        "GENERATION_INPUT_ASSET_MEDIA_NOT_FOUND",
        "GENERATION_INPUT_ASSET_MEDIA_MISMATCH",
        "GENERATION_INPUT_ASSET_REFERENCE_INVALID",
        "GENERATION_INPUT_ASSET_UNVERIFIED",
        "GENERATION_INPUT_REQUIRED",
        "GENERATION_INPUT_MEDIA_TYPE_INVALID",
        "GENERATION_INPUT_COUNT_INVALID",
        "GENERATION_INPUT_TOO_LARGE",
        "GENERATION_INPUT_ROLES_UNSUPPORTED",
        "CREATIVE_REFERENCE_MEDIA_UNSUPPORTED",
        "GENERATION_PROVIDER_INPUT_CONTRACT_UNAVAILABLE",
        "GENERATION_INSUFFICIENT_CREDITS",
        "GENERATION_BILLING_ACCOUNT_MISSING",
        "GENERATION_BILLING_CURRENCY_MISMATCH",
        "GENERATION_ESTIMATED_COST_INVALID",
        "GENERATION_WORKSPACE_CONCURRENCY_LIMIT",
    }
)


_VISUAL_INPUT_CHANGES = frozenset(
    {
        "GENERATION_INPUT_ASSET_NOT_ACCESSIBLE",
        "GENERATION_INPUT_ASSET_VERSION_NOT_FOUND",
        "GENERATION_INPUT_ASSET_CONTENT_MISMATCH",
        "GENERATION_INPUT_ASSET_MEDIA_REQUIRED",
        "GENERATION_INPUT_ASSET_MEDIA_NOT_FOUND",
        "GENERATION_INPUT_ASSET_MEDIA_MISMATCH",
    }
)


class HttpContractError(RuntimeError):
    def __init__(self, code: str, *, status_code: int = 400, details: dict[str, object] | None = None) -> None:
        self.code = code
        self.status_code = status_code
        self.details = details or {}
        super().__init__(code)


class StoryboardContractRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()

        async def handler(request: Request):
            try:
                return await original(request)
            except HttpContractError as error:
                return _error_response(request, error.code, error.status_code, error.details)
            except StoryboardError as error:
                return _storyboard_error_response(request, error)
            except HTTPException as error:
                return _http_exception_response(request, error)

        return handler


def create_storyboard_router(dependencies: StoryboardHttpDependencies) -> APIRouter:
    result = APIRouter(route_class=StoryboardContractRoute)

    notes_path = "/projects/{project_id}/storyboards/{board_id}/shots/{shot_id}/video-candidates/{candidate_id}/notes"

    @result.get(notes_path, name="read_candidate_review_notes")
    @result.post(notes_path, name="create_candidate_review_note")
    @result.patch(notes_path, name="resolve_candidate_review_note")
    async def candidate_review_notes(request: Request, project_id: str, board_id: str, shot_id: str, candidate_id: str):
        trusted = await _trusted_context(request, dependencies)
        await _authorize_project_scope(dependencies.project_scope_authorizer, trusted, project_id)
        context = _access_context_from_trusted(trusted, project_id)
        _require_permission(context.permissions, "shot.view")
        if request.method != "GET":
            _require_manage(context)
        board = dependencies.service.get_storyboard(context, board_id)
        shot = next((item for item in board.shots if item.shot_id == shot_id), None)
        if not shot:
            raise HttpContractError("SHOT_NOT_FOUND", status_code=404)
        generation, notes = dependencies.generation_runtime, dependencies.candidate_reviews
        if generation is None or notes is None:
            raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
        try:
            artifact, source = await generation.generated_artifact_file(trusted, project_id, candidate_id)
            task = await generation.get_task(trusted, project_id, artifact.task_id)
        except (LookupError, TaskScopeNotFound) as error:
            raise HttpContractError("GENERATED_ASSET_NOT_FOUND", status_code=404) from error
        except GenerationRuntimeUnavailable as error:
            raise HttpContractError(error.code, status_code=503) from error
        bound = task.task_id in _recorded_shot_tasks(board, {shot_id})[shot_id]
        adopted = any(item.new_media_id == candidate_id for item in shot.replacements)
        if (
            not (bound or adopted)
            or artifact.media_type != "video"
            or task.status is not TaskStatus.SUCCEEDED
            or candidate_id not in task.output_asset_ids
        ):
            raise HttpContractError("GENERATED_ASSET_NOT_FOUND", status_code=404)
        key = review_scope(context.scope, board_id, shot_id, candidate_id)
        if request.method == "GET":
            return _data_response(context.request_id, await asyncio.to_thread(notes.list_notes, key))
        payload = await _json_object(request)
        if request.method == "PATCH":
            resolved = payload.get("resolved")
            if not isinstance(resolved, bool):
                raise HttpContractError("INVALID_ACTION_PAYLOAD")
            written = await asyncio.to_thread(notes.resolve, key, _required_text(payload, "id"), resolved)
        else:
            try:
                note = CandidateNote.model_validate(payload)
            except ValidationError as error:
                raise HttpContractError("INVALID_ACTION_PAYLOAD", status_code=422) from error
            from server.xingjing_editing_runtime.runtime import FFprobeRenderMediaProbe

            duration = await FFprobeRenderMediaProbe().probe_duration_ms(Path(source))
            if duration is not None and (note.endMs or note.atMs) > duration:
                raise HttpContractError("GENERATION_EDIT_INTERVAL_INVALID", status_code=422)
            written = await asyncio.to_thread(notes.add, key, context.actor_id, board.version, task.task_id, note)
        return _data_response(context.request_id, written)

    async def import_creator_file(
        request: Request,
        project_id: str,
        upload_id: str,
        *,
        board_id: str = "",
        shot_id: str = "",
        parent_id: str | None = None,
    ) -> GenerationTask:
        from server.xingjing_creative_assistant.types import CreativeError

        generation = dependencies.generation_runtime
        if generation is None:
            raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
        try:
            return await generation.import_creator_media(
                await _trusted_context(request, dependencies),
                project_id,
                upload_id,
                board_id=board_id,
                shot_id=shot_id,
                parent_id=parent_id,
            )
        except CreativeError as error:
            raise HttpContractError(error.code, status_code=error.status) from error
        except (ValueError, LookupError, GenerationRuntimeUnavailable) as error:
            raise HttpContractError("GENERATION_INPUT_ASSET_NOT_ACCESSIBLE", status_code=422) from error

    @result.get("/projects/{project_id}/creative-canvas", name="read_creation_canvas")
    @result.put("/projects/{project_id}/creative-canvas", name="save_creation_canvas")
    async def creative_canvas(request: Request, project_id: str):
        context = await _access_context(request, project_id, dependencies)
        _require_permission(context.permissions, "shot.view")
        board_id = request.query_params.get("storyboardId", "")
        shot_id = request.query_params.get("shotId", "")
        if bool(board_id) != bool(shot_id) or max(len(board_id), len(shot_id)) > 160:
            raise HttpContractError("INVALID_CANVAS_SCOPE")
        if board_id:
            board = dependencies.service.get_storyboard(context, board_id)
            if not any(shot.shot_id == shot_id for shot in board.shots):
                raise HttpContractError("SHOT_NOT_FOUND", status_code=404)
        store = dependencies.canvases
        if store is None:
            raise HttpContractError("CANVAS_UNAVAILABLE", status_code=503)
        if request.method == "GET":
            data = await asyncio.to_thread(store.read, context.scope, board_id, shot_id)
        else:
            _require_manage(context)
            try:
                body = SaveCanvas.model_validate(await _json_object(request))
            except ValidationError as error:
                raise HttpContractError("INVALID_CANVAS_GRAPH", status_code=422) from error
            data = await asyncio.to_thread(
                store.write, context.scope, board_id, shot_id, body.expectedRevision, body.graph
            )
        return _data_response(context.request_id, data)

    @result.post("/projects/{project_id}/creative-canvas/import", name="import_creation_canvas_media")
    async def import_canvas_media(request: Request, project_id: str):
        context = await _access_context(request, project_id, dependencies)
        _require_manage(context)
        _require_permission(context.permissions, "generation.view")
        body = await _json_object(request)
        task = await import_creator_file(request, project_id, _required_text(body, "uploadId"))
        return _data_response(context.request_id, {"candidate": _output_candidates(task, project_id)[0]})

    @result.get("/projects/{project_id}/storyboards/{storyboard_id}/shots/{shot_id}/continuity")
    async def get_continuity(request: Request, project_id: str, storyboard_id: str, shot_id: str):
        context = await _access_context(request, project_id, dependencies)
        board = dependencies.service.get_storyboard(context, storyboard_id)
        shot = next((item for item in board.shots if item.shot_id == shot_id), None)
        if shot is None:
            raise HttpContractError("SHOT_NOT_FOUND", status_code=404)
        if dependencies.continuity is None:
            raise HttpContractError("STORYBOARD_CONTINUITY_UNAVAILABLE", status_code=503)
        return _data_response(
            context.request_id,
            {"version": board.version, "facts": dependencies.continuity.for_shot(context, board, shot)},
        )

    @result.post("/projects/{project_id}/storyboards/{storyboard_id}/shots/{shot_id}/continuity")
    async def save_continuity(request: Request, project_id: str, storyboard_id: str, shot_id: str):
        context = await _access_context(request, project_id, dependencies)
        _require_manage(context)
        board = dependencies.service.get_storyboard(context, storyboard_id)
        body = _object(await request.json(), code="INVALID_JSON_BODY")
        version = body.get("expectedVersion")
        if type(version) is not int or version < 1:
            raise HttpContractError("INVALID_STORYBOARD_VERSION")
        shot = next((item for item in board.shots if item.shot_id == shot_id), None)
        original = shot
        if original is None:
            previous = next((item for item in board.versions if item.number == version), None)
            if previous is not None:
                original = next((item for item in previous.shots if item.shot_id == shot_id), None)
        if original is None:
            raise HttpContractError("SHOT_NOT_FOUND", status_code=404)
        if dependencies.continuity is None:
            raise HttpContractError("STORYBOARD_CONTINUITY_UNAVAILABLE", status_code=503)
        subject_id = body.get("subjectId")
        if subject_id is not None and (not isinstance(subject_id, str) or not 0 < len(subject_id) <= 128):
            raise HttpContractError("STORYBOARD_CONTINUITY_INVALID")
        fact = dependencies.continuity.record(
            context,
            board,
            original,
            expected_version=version,
            subject=_required_text(body, "subject"),
            subject_id=subject_id,
            attribute=_required_text(body, "attribute"),
            value=_required_text(body, "value"),
            effective_from=cast(EffectiveFrom, _required_text(body, "effectiveFrom")),
            request_key=request.headers.get("Idempotency-Key", ""),
        )
        facts = dependencies.continuity.for_shot(context, board, shot) if shot is not None else ()
        return _data_response(context.request_id, {"fact": fact, "facts": facts})

    @result.get("/projects/{project_id}/prompt-templates")
    async def list_prompt_templates(request: Request, project_id: str):
        context = await _access_context(request, project_id, dependencies)
        if dependencies.prompt_repository is None:
            raise HttpContractError("PROMPT_TEMPLATE_STORE_UNAVAILABLE", status_code=503)
        usages = {
            prompt_id: sum(
                1
                for storyboard in _all_storyboards(dependencies, context)
                for shot in storyboard.shots
                if shot.prompt_template_id == prompt_id
            )
            for prompt_id in (item.prompt_id for item in dependencies.prompt_repository.list(context.scope))
        }
        items = dependencies.prompt_repository.list(context.scope)
        return _data_response(
            context.request_id,
            [{**item.to_dict(usage_count=usages.get(item.prompt_id, 0)), "modelAdapterVersions": []} for item in items],
        )

    @result.post("/projects/{project_id}/prompt-templates")
    async def create_prompt_template(request: Request, project_id: str):
        context = await _access_context(request, project_id, dependencies)
        _require_manage(context)
        if dependencies.prompt_repository is None:
            raise HttpContractError("PROMPT_TEMPLATE_STORE_UNAVAILABLE", status_code=503)
        body = _object(await request.json(), code="INVALID_JSON_BODY")
        now = datetime.now(UTC)
        template, replayed = dependencies.prompt_repository.create(
            context.scope,
            name=_required_text(body, "name"),
            media_type=_required_text(body, "mediaType"),
            template=_required_text(body, "template"),
            negative_prompt=str(body.get("negativePrompt") or ""),
            variables=_optional_string_list(body.get("variables"), code="INVALID_PROMPT_VARIABLES"),
            model_adapter_versions=(),
            idempotency_key=request.headers.get("Idempotency-Key", ""),
            audit=AuditEvent(
                context.tenant_id,
                context.workspace_id,
                context.project_id,
                context.request_id,
                context.actor_id,
                "storyboard.prompt_template_created",
                "pending",
                "succeeded",
                now,
                {},
                {},
            ),
        )
        return _data_response(context.request_id, {**template.to_dict(), "modelAdapterVersions": []}, replayed=replayed)

    @result.put("/projects/{project_id}/prompt-templates/{prompt_id}")
    async def update_prompt_template(request: Request, project_id: str, prompt_id: str):
        context = await _access_context(request, project_id, dependencies)
        _require_manage(context)
        repository = dependencies.prompt_repository
        if repository is None:
            raise HttpContractError("PROMPT_TEMPLATE_STORE_UNAVAILABLE", status_code=503)
        current = repository.get(context.scope, prompt_id)
        if current is None or current.archived_at is not None:
            raise HttpContractError("PROMPT_TEMPLATE_NOT_FOUND", status_code=404)
        expected = _expected_version(request, {})
        body = _object(await request.json(), code="INVALID_JSON_BODY")
        updated = replace(
            current,
            name=_required_text(body, "name"),
            media_type=_required_text(body, "mediaType"),
            template=_required_text(body, "template"),
            negative_prompt=str(body.get("negativePrompt") or ""),
            variables=_optional_string_list(body.get("variables"), code="INVALID_PROMPT_VARIABLES"),
            model_adapter_versions=current.model_adapter_versions,
            version=expected + 1,
            updated_at=datetime.now(UTC),
        )
        stored, replayed = repository.update(
            context.scope,
            updated,
            expected_version=expected,
            idempotency_key=request.headers.get("Idempotency-Key", ""),
            audit=AuditEvent(
                context.tenant_id,
                context.workspace_id,
                context.project_id,
                context.request_id,
                context.actor_id,
                "storyboard.prompt_template_updated",
                prompt_id,
                "succeeded",
                updated.updated_at,
                current.to_dict(),
                updated.to_dict(),
            ),
        )
        return _data_response(context.request_id, {**stored.to_dict(), "modelAdapterVersions": []}, replayed=replayed)

    @result.delete("/projects/{project_id}/prompt-templates/{prompt_id}")
    async def archive_prompt_template(request: Request, project_id: str, prompt_id: str):
        context = await _access_context(request, project_id, dependencies)
        _require_manage(context)
        repository = dependencies.prompt_repository
        if repository is None:
            raise HttpContractError("PROMPT_TEMPLATE_STORE_UNAVAILABLE", status_code=503)
        current = repository.get(context.scope, prompt_id)
        if current is None:
            raise HttpContractError("PROMPT_TEMPLATE_NOT_FOUND", status_code=404)
        expected = _expected_version(request, {})
        now = datetime.now(UTC)
        archived = replace(current, version=expected + 1, updated_at=now, archived_at=now)
        stored, replayed = repository.update(
            context.scope,
            archived,
            expected_version=expected,
            idempotency_key=request.headers.get("Idempotency-Key", ""),
            audit=AuditEvent(
                context.tenant_id,
                context.workspace_id,
                context.project_id,
                context.request_id,
                context.actor_id,
                "storyboard.prompt_template_archived",
                prompt_id,
                "succeeded",
                now,
                current.to_dict(),
                archived.to_dict(),
            ),
        )
        return _data_response(context.request_id, {**stored.to_dict(), "modelAdapterVersions": []}, replayed=replayed)

    @result.get("/projects/{project_id}/storyboard-audit")
    async def query_storyboard_audit(request: Request, project_id: str):
        context = await _access_context(request, project_id, dependencies)
        _require_permission(context.permissions, "shot.view")
        if dependencies.audit_repository is None:
            raise HttpContractError("STORYBOARD_AUDIT_UNAVAILABLE", status_code=503)
        events = dependencies.audit_repository.query_audit(
            context.scope,
            storyboard_id=request.query_params.get("objectId"),
            request_id=request.query_params.get("requestId"),
            actor_id=request.query_params.get("actorId"),
            action=request.query_params.get("action"),
        )
        return _data_response(
            context.request_id,
            [
                {
                    "requestId": item.request_id,
                    "actorId": item.actor_id,
                    "action": item.action,
                    "objectId": item.object_id,
                    "result": item.result,
                    "occurredAt": item.occurred_at.isoformat(),
                    "before": item.before,
                    "after": item.after,
                    "errorCode": item.error_code,
                }
                for item in events
            ],
        )

    @result.get("/projects/{project_id}/shots")
    async def list_shots(request: Request, project_id: str):
        context = await _access_context(request, project_id, dependencies)
        episode_id = request.query_params.get("episodeId")
        board_id = request.query_params.get("storyboardId")
        browse = request.query_params.get("browseStoryboard") == "true"
        if board_id and not browse:
            board = dependencies.service.get_storyboard(context, board_id)
            storyboards = (board,)
        else:
            storyboards = _all_storyboards(dependencies, context)
        storyboards = tuple(board for board in storyboards if episode_id is None or board.episode_id == episode_id)
        boards = sorted(storyboards, key=lambda board: (board.created_at, board.storyboard_id))
        if browse and boards:
            picked = next((board for board in boards if board.storyboard_id == board_id), boards[-1])
            storyboards = (picked,)
        search = (request.query_params.get("search") or "").casefold()
        status = request.query_params.get("status")
        has_issues = _optional_bool(request.query_params.get("hasIssues"))
        items = [
            (storyboard, shot)
            for storyboard in storyboards
            for shot in storyboard.shots
            if _matches(storyboard, shot, search, status, has_issues)
        ]
        items.sort(key=lambda pair: (pair[0].episode_id, pair[1].position, pair[1].shot_id))
        offset = _non_negative_integer(request.query_params.get("pageToken"), default=0, code="INVALID_PAGE_TOKEN")
        page_size = _bounded_integer(
            request.query_params.get("pageSize"), default=20, minimum=1, maximum=200, code="INVALID_PAGE_SIZE"
        )
        if browse and offset >= len(items):
            offset = max(0, (len(items) - 1) // page_size * page_size)
        page = items[offset : offset + page_size]
        names = await _page_asset_names(page, context, dependencies)
        past_outputs = await _past_shot_outputs(page, context, dependencies)
        selected = [
            await _with_generation_facts(
                project_shot(
                    board,
                    shot,
                    names,
                    include_script="script.view" in context.permissions,
                    include_history=request.query_params.get("omitHistory") != "true",
                ),
                context,
                dependencies,
                past_outputs.get((board.storyboard_id, shot.shot_id), []),
                shot.generation_submission,
            )
            for board, shot in page
        ]
        next_token = str(offset + page_size) if offset + page_size < len(items) else None
        collection_version = max((storyboard.version for storyboard in storyboards), default=0)
        return {
            "data": selected,
            "meta": {
                "requestId": context.request_id,
                "page": {"nextToken": next_token, **({"total": len(items)} if browse else {})},
                "collectionVersion": collection_version,
                **(
                    {
                        "shotList": {
                            "boards": [
                                {
                                    "id": board.storyboard_id,
                                    "episodeId": board.episode_id,
                                    "version": board.version,
                                    "status": board.status.value,
                                    "count": len(board.shots),
                                    "selectedFrames": sum(bool(shot.selected_media_id) for shot in board.shots),
                                }
                                for board in boards
                            ],
                            "boardId": storyboards[0].storyboard_id if storyboards else None,
                            "canEdit": "shot.manage" in context.permissions,
                            "canGenerate": {"shot.manage", "generation.manage"}.issubset(context.permissions),
                            "requestedBoardUnavailable": bool(
                                board_id and all(b.storyboard_id != board_id for b in boards)
                            ),
                            "offset": offset,
                            "order": [shot.shot_id for _, shot in items],
                        }
                    }
                    if browse
                    else {}
                ),
                **(
                    {"qualityPolicy": dependencies.service.quality_policy_descriptor()}
                    if request.query_params.get("includeQualityPolicy") == "true"
                    else {}
                ),
            },
        }

    @result.get("/projects/{project_id}/shots/image-needs")
    async def shot_image_needs(request: Request, project_id: str):
        context = await _access_context(request, project_id, dependencies)
        _require_permission(context.permissions, "asset.view")
        episode_id = request.query_params.get("episodeId")
        if not episode_id or len(episode_id) > 128:
            raise HttpContractError("EPISODE_ID_REQUIRED")
        board = max(
            (item for item in _all_storyboards(dependencies, context) if item.episode_id == episode_id),
            key=lambda item: (item.created_at, item.storyboard_id),
            default=None,
        )
        if board is None:
            return _data_response(context.request_id, {"board": None, "shots": 0, "remaining": 0, "items": []})
        trusted = await _trusted_context(request, dependencies)
        data = await _episode_image_needs(dependencies, context, trusted, board)
        return _data_response(context.request_id, data)

    @result.get("/projects/{project_id}/shots/{shot_id}")
    async def get_shot(request: Request, project_id: str, shot_id: str):
        context = await _access_context(request, project_id, dependencies)
        for storyboard in _all_storyboards(dependencies, context):
            shot = next((item for item in storyboard.shots if item.shot_id == shot_id), None)
            if shot is not None:
                page = [(storyboard, shot)]
                names = await _page_asset_names(page, context, dependencies)
                past_outputs = await _past_shot_outputs(page, context, dependencies)
                projected = await _with_generation_facts(
                    project_shot(storyboard, shot, names, include_script="script.view" in context.permissions),
                    context,
                    dependencies,
                    past_outputs.get((storyboard.storyboard_id, shot.shot_id), []),
                    shot.generation_submission,
                )
                return {"data": projected, "meta": {"requestId": context.request_id}}
        raise HttpContractError("SHOT_NOT_FOUND", status_code=404)

    @result.get("/projects/{project_id}/storyboards/{storyboard_id}/shots/{shot_id}/generation-receipt")
    @result.post("/projects/{project_id}/storyboards/{storyboard_id}/shots/{shot_id}/generation-receipt")
    async def shot_generation_receipt(request: Request, project_id: str, storyboard_id: str, shot_id: str):
        from server.xingjing_storyboard.service import shot_generation_identity

        context = await _access_context(request, project_id, dependencies)
        _require_permission(context.permissions, "generation.manage")
        board = dependencies.service.get_storyboard(context, storyboard_id)
        shot = next((item for item in board.shots if item.shot_id == shot_id), None)
        if shot is None:
            raise HttpContractError("SHOT_NOT_FOUND", status_code=404)
        key = request.headers.get("Idempotency-Key", "").strip()
        if len(key) > 128:
            raise HttpContractError("IDEMPOTENCY_KEY_REQUIRED")
        generation = dependencies.generation_runtime
        if generation is None or generation.repository is None:
            raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
        current = shot.generation_submission or {}
        submission_key = (
            f"m05-generation:{shot_generation_identity(context, storyboard_id, key)}"
            if key
            else current.get("idempotency_key")
        )
        if not isinstance(submission_key, str):
            if request.method == "POST":
                raise HttpContractError("GENERATION_SUBMISSION_MISMATCH", status_code=409)
            return _data_response(context.request_id, {"taskId": None, "pendingBinding": False})
        task = await generation.repository.get_by_idempotency_scope(
            f"{context.workspace_id}:{submission_key}", project_id=project_id
        )
        if request.method == "POST":
            _require_manage(context)
            target = _required_text(await _json_object(request), "taskId")
            if (
                task is None
                or task.task_id != target
                or task.request.parameters.get("shot_id") != shot_id
                or current.get("idempotency_key") != submission_key
            ):
                raise HttpContractError("GENERATION_SUBMISSION_MISMATCH", status_code=409)
            if current.get("state") == "pending":
                dependencies.service.bind_prepared_generation_task(
                    context, storyboard_id=storyboard_id, shot_id=shot_id, task_id=target, submission_key=submission_key
                )
            return _data_response(context.request_id, {"taskId": target, "pendingBinding": False})
        return _data_response(
            context.request_id,
            {
                "taskId": task.task_id if task and task.request.parameters.get("shot_id") == shot_id else None,
                "pendingBinding": current.get("state") == "pending"
                and current.get("idempotency_key") == submission_key,
            },
        )

    @result.get("/projects/{project_id}/storyboards/{storyboard_id}/shots/{shot_id}/visual-inputs")
    async def shot_visual_inputs(request: Request, project_id: str, storyboard_id: str, shot_id: str):
        context = await _access_context(request, project_id, dependencies)
        board = dependencies.service.get_storyboard(context, storyboard_id)
        if board.version != _expected_version(request, {}):
            raise VersionConflict("VERSION_CONFLICT", details={"currentVersion": board.version})
        shot = next((item for item in board.shots if item.shot_id == shot_id), None)
        if shot is None:
            raise HttpContractError("SHOT_NOT_FOUND", status_code=404)
        trusted = await _trusted_context(request, dependencies)
        rows = []
        query = request.query_params
        preferred_ids, preferred_versions = query.getlist("preferredAsset"), query.getlist("preferredVersion")
        preferred_sources = query.getlist("preferredSource")
        if (
            len(preferred_ids) != len(preferred_versions)
            or len(preferred_ids) != len(set(preferred_ids))
            or (preferred_sources and len(preferred_sources) != len(preferred_ids))
        ):
            raise HttpContractError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
        preferred_by_asset = dict(zip(preferred_ids, preferred_versions, strict=True))
        sources_by_asset = dict(zip(preferred_ids, preferred_sources, strict=True)) if preferred_sources else {}
        linked: dict[str, set[AssetReference]] = {}
        for ref in shot.asset_references:
            linked.setdefault(ref.asset_id, set()).add(ref)
        for asset_id, bindings in linked.items():
            if len(bindings) != 1:
                rows.append({"id": asset_id, "reason": "conflict"})
                continue
            ref = next(iter(bindings))
            preferred = preferred_by_asset.get(ref.asset_id)
            rows.append(
                await _visual_choice(
                    dependencies,
                    context,
                    trusted,
                    board,
                    shot,
                    ref,
                    preferred,
                    sources_by_asset.get(ref.asset_id) or None,
                    include_options=True,
                )
            )
        return _data_response(context.request_id, rows)

    @result.post("/projects/{project_id}/shots/actions")
    async def shot_actions(request: Request, project_id: str):
        context = await _access_context(request, project_id, dependencies)
        body = await _json_object(request)
        action = _required_text(body, "action")
        payload = _object(body.get("payload"), code="INVALID_ACTION_PAYLOAD")
        from server.xingjing_ai.service import AiConfigurationError, bind_options

        if action == "generateShots":
            bind_options("storyboard", body)
        elif action in {"generateShotMedia", "prepareCreativePrompt"}:
            bind_options("video" if payload.get("mediaType") == "video" else "image", body)
        if action == "reviseStoryboard":
            revision = dependencies.service.revise_frozen_storyboard(
                context,
                storyboard_id=_required_text(payload, "storyboardId"),
                expected_version=_expected_version(request, payload),
                idempotency_key=request.headers.get("Idempotency-Key", ""),
                keep_visuals=payload.get("keepVisuals") is True,
            )
            return _action_response(
                context,
                {"storyboardId": revision.storyboard.storyboard_id},
                replayed=revision.replayed,
                version=revision.storyboard.version,
            )
        if action == "preflightImport":
            _require_manage(context)
            upload = _upload(dependencies, context, _required_text(payload, "uploadId"))
            imported = import_shots(_required_text(payload, "fileName"), upload.content)
            return _action_response(
                context,
                {
                    "batch": _batch(
                        "preflight", [item.shot_id or str(item.position) for item in imported], context.request_id
                    )
                },
            )
        if action == "commitImport":
            upload = _upload(dependencies, context, _required_text(payload, "uploadId"))
            result_value = dependencies.service.import_storyboard(
                context,
                episode_id=_required_text(payload, "episodeId"),
                filename=upload.filename,
                content=upload.content,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
            persisted = dependencies.service.get_storyboard(context, result_value.storyboard.storyboard_id)
            return _action_response(
                context,
                {"shots": [project_shot(persisted, shot) for shot in persisted.shots]},
                replayed=result_value.replayed,
                version=persisted.version,
            )
        if action == "createExport":
            storyboard = dependencies.service.get_storyboard(context, _required_text(payload, "storyboardId"))
            try:
                format_value = ExportFormat(_required_text(payload, "format"))
            except ValueError as error:
                raise HttpContractError("UNSUPPORTED_EXPORT_FORMAT") from error
            exported = dependencies.service.export_storyboard(
                context,
                storyboard_id=storyboard.storyboard_id,
                format=format_value,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
            export_id = dependencies.upload_store.put_export(
                context, exported.content, exported.media_type, exported.filename
            )
            return _action_response(
                context,
                {
                    "task": {
                        "taskId": export_id,
                        "status": "succeeded",
                        "downloadUrl": f"/api/v1/projects/{context.project_id}/storyboard-exports/{export_id}",
                    }
                },
                replayed=exported.replayed,
            )
        if action == "generateShots":
            _require_manage(context)
            episode_id = _required_text(payload, "episodeId")
            script_version_id = _required_text(payload, "scriptVersionId")
            asset_snapshot_id = _required_text(payload, "assetSnapshotId")
            if dependencies.smart_draft_generator is None:
                raise HttpContractError("SMART_STORYBOARD_SOURCE_UNAVAILABLE", status_code=503)
            if dependencies.check_episode_binding is not None:
                await asyncio.to_thread(
                    dependencies.check_episode_binding, context, episode_id, script_version_id, asset_snapshot_id
                )
            try:
                drafts = dependencies.smart_draft_generator(
                    context,
                    script_version_id,
                    asset_snapshot_id,
                    request.headers.get("Idempotency-Key", ""),
                )
            except ContractViolation as error:
                if str(error) == "SMART_STORYBOARD_REQUEST_IN_PROGRESS":
                    raise HttpContractError("SMART_STORYBOARD_REQUEST_IN_PROGRESS", status_code=409) from error
                raise
            if inspect.isawaitable(drafts):
                try:
                    drafts = await drafts
                except ContractViolation as error:
                    if str(error) == "SMART_STORYBOARD_REQUEST_IN_PROGRESS":
                        raise HttpContractError("SMART_STORYBOARD_REQUEST_IN_PROGRESS", status_code=409) from error
                    if str(error) == "SMART_STORYBOARD_MODEL_FAILED":
                        raise HttpContractError(
                            "SMART_STORYBOARD_MODEL_FAILED",
                            status_code=503,
                            details=error.details,
                        ) from error
                    raise
            result_value = dependencies.service.create_storyboard(
                context,
                episode_id=episode_id,
                shots=drafts.drafts if isinstance(drafts, SmartDraftResult) else drafts,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
                source_context=drafts.source_context if isinstance(drafts, SmartDraftResult) else None,
            )
            persisted = dependencies.service.get_storyboard(context, result_value.storyboard.storyboard_id)
            return _action_response(
                context,
                {
                    "shots": [project_shot(persisted, shot) for shot in persisted.shots],
                    "message": "已基于冻结剧本和资产快照创建分镜草案",
                },
                replayed=result_value.replayed,
                version=persisted.version,
            )
        if action == "importShotCandidate":
            _require_manage(context)
            _require_permission(context.permissions, "generation.view")
            storyboard = dependencies.service.get_storyboard(context, _required_text(payload, "storyboardId"))
            shot_id = _required_text(body, "targetId")
            if not any(item.shot_id == shot_id for item in storyboard.shots):
                raise HttpContractError("SHOT_NOT_FOUND", status_code=404)
            task = await import_creator_file(
                request,
                project_id,
                _required_text(payload, "uploadId"),
                board_id=storyboard.storyboard_id,
                shot_id=shot_id,
                parent_id=_optional_text(payload, "sourceId"),
            )
            result_value = dependencies.service.add_imported_candidate(
                context,
                storyboard_id=storyboard.storyboard_id,
                shot_id=shot_id,
                task_id=task.task_id,
                expected_version=_expected_version(request, payload),
            )
            return _action_response(
                context,
                {"candidate": _output_candidates(task, project_id)[0]},
                replayed=result_value.replayed,
                version=result_value.storyboard.version,
            )
        if action in {"generateShotMedia", "prepareCreativePrompt"}:
            _require_manage(context)
            _require_permission(context.permissions, "generation.manage")
            preview = action == "prepareCreativePrompt"
            if preview and _required_text(payload, "forAction") != "generateShotMedia":
                raise HttpContractError("UNSUPPORTED_SHOT_ACTION")
            shot_id = _required_text(body, "targetId")
            storyboard = _storyboard_for_shots(_all_storyboards(dependencies, context), (shot_id,))
            expected = _expected_version(request, payload)
            media_type = _required_text(payload, "mediaType")
            if media_type not in {"image", "video"}:
                raise HttpContractError("GENERATION_MEDIA_TYPE_INVALID")
            target_shot = next(item for item in storyboard.shots if item.shot_id == shot_id)
            prior = target_shot.generation_submission or {}
            pending = prior.get("state") == "pending"
            resuming = pending and not preview and "previewToken" not in payload
            reference_mode = payload.get(
                "referenceMode", prior.get("reference_mode", "linked") if resuming else "linked"
            )
            if not isinstance(reference_mode, str) or reference_mode not in {"linked", "description", "visual"}:
                raise HttpContractError("GENERATION_INPUT_REFERENCE_MODE_INVALID")
            try:
                reference_ids = creative_reference_ids(payload)
                override = approved_prompt(payload)
            except ValueError as error:
                raise HttpContractError(str(error)) from error
            trusted = TrustedWorkspaceContext(
                tenant_id=context.tenant_id,
                workspace_id=context.workspace_id,
                actor_id=context.actor_id,
                request_id=context.request_id,
                permissions=context.permissions,
                role="",
            )
            generation = dependencies.generation_runtime
            if preview and storyboard.version != expected:
                raise VersionConflict("VERSION_CONFLICT", details={"currentVersion": storyboard.version})
            if "referenceUpdate" in payload:
                _require_permission(context.permissions, "asset.view")
                update = payload["referenceUpdate"]
                if (
                    not isinstance(update, dict)
                    or set(update) != {"assetId", "versionId"}
                    or not all(isinstance(item, str) and 0 < len(item) <= 128 for item in update.values())
                ):
                    raise HttpContractError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
                if generation is None:
                    raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
                if not await generation.is_current_reference_version(
                    trusted, project_id, update["assetId"], update["versionId"]
                ):
                    raise HttpContractError("SHOT_VISUAL_INPUTS_CHANGED", status_code=409)
            replaceable_key = None
            if pending and not preview and payload.get("replaceUnaccepted") is True and payload.get("previewToken"):
                replaceable_key = await _unaccepted_reservation(dependencies, context, prior)
            replay_prior = pending and not replaceable_key
            raw_operation = payload.get("mediaOperation", prior.get("media_operation") if resuming else None)
            try:
                operation = ShotMediaOperation.model_validate(raw_operation) if raw_operation is not None else None
            except ValueError as error:
                raise HttpContractError("GENERATION_INPUT_ASSET_REFERENCE_INVALID") from error
            if operation and (
                media_type != ("image" if operation.kind in {"variant", "region"} else "video")
                or not resuming
                and not preview
                and not payload.get("previewToken")
            ):
                raise HttpContractError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
            media_options = cast(dict[str, JsonValue] | None, body.get("aiOptions"))
            if resuming:
                if "ai_options" in prior:
                    original_options = cast(dict[str, JsonValue], prior["ai_options"])
                    if media_options is not None and media_options != original_options:
                        raise HttpContractError("SHOT_GENERATION_SUBMISSION_PENDING", status_code=409)
                    media_options = original_options
                    bind_options(media_type, {"aiOptions": media_options})
                if "expected_quote" in prior:
                    if "expectedQuote" in payload and payload["expectedQuote"] != prior["expected_quote"]:
                        raise HttpContractError("SHOT_GENERATION_SUBMISSION_PENDING", status_code=409)
                    payload = {**payload, "expectedQuote": prior["expected_quote"]}
                override = cast(str | None, prior.get("production_prompt"))
                reference_ids = tuple(cast(list[str], prior.get("reference_ids", [])))
            attachments = []
            parent: dict[str, object] | None = None
            if operation and operation.sourceId:
                if generation is None:
                    raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
                if operation.sourceId in reference_ids:
                    raise HttpContractError("GENERATION_INPUT_ASSET_DUPLICATE")
                try:
                    artifact, source_path = await generation.generated_artifact_file(
                        trusted, project_id, operation.sourceId
                    )
                    owner = await generation.get_task(trusted, project_id, artifact.task_id)
                except LookupError as error:
                    raise HttpContractError("GENERATION_INPUT_ASSET_NOT_ACCESSIBLE", status_code=404) from error
                except GenerationRuntimeUnavailable as error:
                    raise HttpContractError(error.code, status_code=503) from error
                if (
                    artifact.media_type != operation.source_media
                    or operation.sourceId not in owner.output_asset_ids
                    or operation.sourceTaskId is not None
                    and operation.sourceTaskId != owner.task_id
                ):
                    raise HttpContractError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
                if operation.kind == "replacement" and operation.endMs is not None:
                    from server.xingjing_editing_runtime.runtime import FFprobeRenderMediaProbe

                    if operation.reviewNoteId:
                        if dependencies.candidate_reviews is None:
                            raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
                        note_scope = review_scope(context.scope, storyboard.storyboard_id, shot_id, operation.sourceId)
                        anchor = await asyncio.to_thread(
                            dependencies.candidate_reviews.anchor, note_scope, operation.reviewNoteId
                        )
                        if operation.reviewAtMs != anchor:
                            raise HttpContractError("GENERATION_EDIT_INTERVAL_INVALID", status_code=422)
                    source_duration = await FFprobeRenderMediaProbe().probe_duration_ms(Path(source_path))
                    if source_duration is not None and operation.endMs > source_duration:
                        raise HttpContractError("GENERATION_EDIT_INTERVAL_INVALID")
                parent = {
                    "id": operation.sourceId,
                    "mediaType": artifact.media_type,
                    "taskId": owner.task_id,
                    "role": "firstFrame" if operation.kind in {"first_frame", "first_last"} else "candidate",
                    "name": target_shot.shot_number if owner.request.parameters.get("shot_id") == shot_id else "",
                }
            if reference_ids:

                async def generated_image(reference_id: str) -> str:
                    if generation is None:
                        raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
                    try:
                        artifact, _ = await generation.generated_artifact_file(trusted, project_id, reference_id)
                        owner = await generation.get_task(trusted, project_id, artifact.task_id)
                    except LookupError as error:
                        raise HttpContractError("GENERATION_INPUT_ASSET_NOT_ACCESSIBLE", status_code=404) from error
                    except GenerationRuntimeUnavailable as error:
                        raise HttpContractError(error.code, status_code=503) from error
                    if artifact.media_type != "image" or reference_id not in owner.output_asset_ids:
                        raise HttpContractError("CREATIVE_REFERENCE_MEDIA_UNSUPPORTED")
                    return target_shot.shot_number if owner.request.parameters.get("shot_id") == shot_id else ""

                try:
                    attachments = await preview_creative_references(trusted, project_id, reference_ids, generated_image)
                except ValueError as error:
                    raise HttpContractError(str(error)) from error
            output_ratio = payload.get(
                "outputAspectRatio", prior.get("output_aspect_ratio") if resuming else "9:16" if preview else None
            )
            if output_ratio is not None and (
                not isinstance(output_ratio, str) or output_ratio not in _SHOT_OUTPUT_RATIOS
            ):
                raise HttpContractError("GENERATION_ASPECT_RATIO_INVALID")
            continuity = (
                dependencies.shot_continuity(context, storyboard, target_shot) if dependencies.shot_continuity else ()
            )
            visual_inputs = _visual_inputs(
                payload.get("visualInputs", prior.get("visual_inputs") if resuming else None),
                target_shot,
                reference_mode,
            )
            applicable_ids = (
                [item["id"] for item in visual_inputs]
                if visual_inputs is not None
                else (
                    [ref.asset_id for ref in target_shot.asset_references if ref.kind != AssetKind.VOICE]
                    if reference_mode != "description"
                    else []
                )
            )
            production_prompt = with_continuity(director_prompt(target_shot, media_type, applicable_ids), continuity)
            if visual_inputs is not None and not preview:
                if pending and "previewToken" not in payload:
                    payload.setdefault("expectedQuote", prior.get("visual_quote"))
                elif not payload.get("previewToken"):
                    raise HttpContractError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
                if not payload.get("expectedQuote"):
                    raise HttpContractError("GENERATION_QUOTE_INVALID")
            input_labels: dict[str, dict[str, object]] = {}
            if visual_inputs is not None and (preview or (expected == storyboard.version and not replay_prior)):
                linked = {ref.asset_id: ref for ref in target_shot.asset_references}
                for selection in visual_inputs:
                    row = await _visual_choice(
                        dependencies,
                        context,
                        trusted,
                        storyboard,
                        target_shot,
                        linked[selection["id"]],
                        selection["versionId"],
                        selection.get("sourceAssetId"),
                    )
                    if row.get("selection") != {k: v for k, v in selection.items() if k != "role"}:
                        raise HttpContractError("SHOT_VISUAL_INPUTS_CHANGED", status_code=409)
                    input_labels[selection["id"]] = row
            prompt = production_prompt
            try:
                prompt = with_creative_direction(prompt, payload) if override is None else override
            except ValueError as error:
                raise HttpContractError(str(error)) from error
            trace: CreativeTrace | None = None
            materials: list[dict[str, object]] = []
            aspect_conflict = None
            if preview or (output_ratio is not None and expected == storyboard.version and not replay_prior):
                if not prompt.strip():
                    raise HttpContractError("SHOT_PROMPT_REQUIRED")
                if len(prompt) > 100_000:
                    raise HttpContractError("GENERATION_REQUEST_INVALID")
                references = shot_generation_references(
                    target_shot,
                    reference_mode,
                    has_additional_references=bool(reference_ids),
                    selected_asset_ids=[item["id"] for item in visual_inputs] if visual_inputs is not None else None,
                )
                titles = await _page_asset_names(((storyboard, target_shot),), context, dependencies) or {}
                versions = {item["id"]: item["versionId"] for item in visual_inputs or ()}
                roles = {item["id"]: item["role"] for item in visual_inputs or () if item.get("role")}
                source_ids = {
                    item["id"]: item["sourceAssetId"] for item in visual_inputs or () if item.get("sourceAssetId")
                }
                materials = [
                    {
                        "id": ref.asset_id,
                        "name": input_labels.get(ref.asset_id, {}).get("name") or titles.get(ref.asset_id, ""),
                        "mediaType": "image",
                        "role": roles.get(ref.asset_id, ref.kind.value),
                        "versionId": versions.get(ref.asset_id, ref.asset_version_id),
                        "version": input_labels.get(ref.asset_id, {}).get("version"),
                        "artworkKind": input_labels.get(ref.asset_id, {}).get("artworkKind"),
                        "sourceName": input_labels.get(ref.asset_id, {}).get("sourceName"),
                        **({"sourceAssetId": source_ids[ref.asset_id]} if ref.asset_id in source_ids else {}),
                    }
                    for ref in references
                ] + attachments
                generation_request = _shot_generation_request(
                    context,
                    storyboard,
                    target_shot,
                    media_type,
                    storyboard.version,
                    prompt,
                    references,
                    reference_ids,
                    visual_inputs,
                    output_ratio,
                    ai_options=media_options,
                    operation=operation,
                )
                if parent and operation and operation.kind != "replacement":
                    materials = [parent, *materials]
                by_id = {item.get("sourceAssetId", item["id"]): item for item in materials}
                materials = [by_id[item] for item in generation_request.input_asset_ids]
                trace = media_creative_trace(
                    generation_request, references=materials, sources=[target_shot.shot_number]
                )
                if (visual_inputs is not None or reference_ids or operation) and generation is not None:
                    try:
                        generation_request = await generation.verify_shot_inputs(
                            trusted, generation_request, visual_inputs or []
                        )
                        trace = await generation.describe_creative_trace(
                            trusted, generation_request, trace, validate_images=True
                        )
                    except (ValueError, GenerationRuntimeUnavailable) as error:
                        if str(error) in _VISUAL_INPUT_CHANGES:
                            raise HttpContractError("SHOT_VISUAL_INPUTS_CHANGED", status_code=409) from error
                        raise HttpContractError(str(error), status_code=422) from error
                elif generation is not None:
                    trace = await generation.describe_creative_trace(trusted, generation_request, trace)
                if operation:
                    trace["edit"] = {**operation.payload(), **({"sourceTaskId": parent["taskId"]} if parent else {})}
                if continuity:
                    trace["continuity"] = [dict(fact) for fact in continuity]
                actual_ratio = trace["settings"].get("aspect_ratio", output_ratio)
                aspect_conflict = aspect_ratio_conflict(prompt, actual_ratio)
                if aspect_conflict and not preview:
                    raise HttpContractError("GENERATION_ASPECT_RATIO_CONFLICT", status_code=409)
            token = hashlib.sha256(
                json.dumps(
                    (
                        storyboard.storyboard_id,
                        storyboard.version,
                        shot_id,
                        media_type,
                        reference_mode,
                        production_prompt,
                        target_shot.negative_prompt,
                        reference_ids,
                        *((visual_inputs,) if visual_inputs is not None else ()),
                        *((operation.payload(),) if operation else ()),
                        *((output_ratio, trace) if trace is not None else ()),
                        *((sorted(media_options.items()),) if media_options else ()),
                    ),
                    ensure_ascii=False,
                    separators=(",", ":"),
                ).encode()
            ).hexdigest()
            if (
                not preview
                and "previewToken" in payload
                and expected == storyboard.version
                and payload["previewToken"] != token
            ):
                raise VersionConflict("VERSION_CONFLICT", details={"currentVersion": storyboard.version})
            if preview:
                assert trace is not None
                return _action_response(
                    context,
                    {
                        "prompt": prompt,
                        "negativePrompt": target_shot.negative_prompt,
                        "sources": [target_shot.shot_number],
                        "previewToken": token,
                        "continuity": list(continuity),
                        "references": materials,
                        "trace": trace,
                        "outputAspectRatio": output_ratio,
                        "supportedOutputAspectRatios": list(_SHOT_OUTPUT_RATIOS)
                        if trace["stage"] == "adapter"
                        else [output_ratio],
                        "aspectRatioConflict": aspect_conflict,
                    },
                    replayed=False,
                    version=storyboard.version,
                )
            if generation is None or generation.repository is None:
                raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
            expected_quote = None
            if "expectedQuote" in payload:
                try:
                    expected_quote = read_expected_quote(payload["expectedQuote"])
                except ValueError as error:
                    raise HttpContractError("GENERATION_QUOTE_INVALID") from error
            prepared = dependencies.service.prepare_shot_generation(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected,
                shot_id=shot_id,
                media_type=media_type,
                reference_mode=reference_mode,
                provider_id=cast(str | None, prior.get("provider_id")) if replay_prior else None,
                model_id=cast(str | None, prior.get("model_id")) if replay_prior else None,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
                production_prompt=override
                if resuming
                else prompt
                if override is not None or prompt != target_shot.prompt
                else None,
                reference_ids=reference_ids,
                visual_inputs=visual_inputs,
                visual_quote=cast(dict[str, object], payload["expectedQuote"]) if visual_inputs is not None else None,
                output_aspect_ratio=output_ratio,
                creative_trace=dict(trace) if trace is not None else None,
                ai_options=media_options,
                expected_quote=cast(dict[str, object] | None, payload.get("expectedQuote")),
                review_token=token if payload.get("previewToken") == token else None,
                media_operation=dict(operation.payload()) if operation else None,
                replaceable_submission_key=replaceable_key,
            )
            shot = prepared.shot
            submission = cast(dict[str, object], shot.generation_submission)
            if "expected_quote" in submission:
                expected_quote = read_expected_quote(submission["expected_quote"])
            media_type = cast(str, submission["media_type"])
            reference_ids = tuple(cast(list[str], submission.get("reference_ids", [])))
            saved_inputs = cast(list[dict[str, str]] | None, submission.get("visual_inputs"))
            references = shot_generation_references(
                shot,
                cast(str, submission.get("reference_mode", "linked")),
                selected_asset_ids=[item["id"] for item in saved_inputs] if saved_inputs is not None else None,
                has_additional_references=bool(reference_ids),
            )
            generation_request = _shot_generation_request(
                context,
                storyboard,
                shot,
                media_type,
                cast(int, submission["source_version"]),
                cast(str, submission.get("production_prompt", shot.prompt)),
                references,
                reference_ids,
                cast(list[dict[str, str]] | None, submission.get("visual_inputs")),
                cast(str | None, submission.get("output_aspect_ratio")),
                cast(dict[str, object] | None, submission.get("creative_trace")),
                ai_options=cast(dict[str, JsonValue] | None, submission.get("ai_options", media_options)),
                operation=ShotMediaOperation.model_validate(submission["media_operation"])
                if submission.get("media_operation")
                else None,
            )
            submission_key = cast(str, submission["idempotency_key"])
            task = await generation.repository.get_by_idempotency_scope(
                f"{context.workspace_id}:{submission_key}", project_id=context.project_id
            )
            if task is None:
                dispatch_token = uuid.uuid4().hex
                dependencies.service.claim_generation_dispatch(
                    context,
                    storyboard_id=storyboard.storyboard_id,
                    shot_id=shot.shot_id,
                    submission_key=submission_key,
                    dispatch_token=dispatch_token,
                )
                try:
                    if visual_inputs is not None:
                        generation_request = await generation.verify_shot_inputs(
                            trusted, generation_request, visual_inputs
                        )
                    task = await generation.submit(
                        trusted,
                        context.project_id,
                        generation_request,
                        idempotency_key=submission_key,
                        **({"expected_quote": expected_quote} if expected_quote is not None else {}),
                    )
                except asyncio.CancelledError:
                    dependencies.service.finish_generation_dispatch(
                        context,
                        storyboard_id=storyboard.storyboard_id,
                        shot_id=shot.shot_id,
                        submission_key=submission_key,
                        dispatch_token=dispatch_token,
                        rejection_code=None,
                    )
                    raise
                except Exception as error:
                    code = str(error)
                    if not re.fullmatch(r"[A-Z][A-Z0-9_]{1,127}", code):
                        code = "GENERATION_SUBMISSION_FAILED"
                    absent = False
                    if code in _GENERATION_ADMISSION_REJECTIONS or isinstance(error, AiConfigurationError):
                        try:
                            absent = (
                                await generation.repository.get_by_idempotency_scope(
                                    f"{context.workspace_id}:{submission_key}", project_id=context.project_id
                                )
                            ) is None
                        except Exception:
                            pass
                    dependencies.service.finish_generation_dispatch(
                        context,
                        storyboard_id=storyboard.storyboard_id,
                        shot_id=shot.shot_id,
                        submission_key=submission_key,
                        dispatch_token=dispatch_token,
                        rejection_code=code if absent else None,
                    )
                    if visual_inputs is not None and absent and code in _VISUAL_INPUT_CHANGES:
                        raise HttpContractError(
                            "SHOT_VISUAL_INPUTS_CHANGED", status_code=409, details={"refreshStoryboard": True}
                        ) from error
                    if isinstance(error, AiConfigurationError):
                        raise
                    raise HttpContractError(code, status_code=503) from error
            recorded = dependencies.service.bind_prepared_generation_task(
                context,
                storyboard_id=storyboard.storyboard_id,
                shot_id=shot.shot_id,
                task_id=task.task_id,
                submission_key=cast(str, submission["idempotency_key"]),
            )
            return _action_response(
                context,
                {"task": _generation_task(task, context), "message": "镜头媒体生成任务已创建"},
                replayed=recorded.replayed,
                version=recorded.storyboard.version,
            )
        if action == "adoptShotMedia":
            _require_manage(context)
            generation = dependencies.generation_runtime
            if generation is None:
                raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
            target_id = _required_text(body, "targetId")
            storyboard = _storyboard_for_shots(_all_storyboards(dependencies, context), (target_id,))
            generated_asset_id = _required_text(payload, "generatedAssetId")
            task_id = _required_text(payload, "taskId")
            trusted = TrustedWorkspaceContext(
                tenant_id=context.tenant_id,
                workspace_id=context.workspace_id,
                actor_id=context.actor_id,
                request_id=context.request_id,
                permissions=context.permissions,
                role="",
            )
            try:
                generated_asset, artifact_path = await generation.generated_artifact_file(
                    trusted, context.project_id, generated_asset_id
                )
                task = await generation.get_task(trusted, context.project_id, task_id)
            except (GenerationRuntimeUnavailable, RuntimeError, LookupError) as error:
                raise HttpContractError("GENERATED_ASSET_NOT_FOUND", status_code=404) from error
            parameters = task.request.parameters
            if task.status is not TaskStatus.SUCCEEDED:
                raise HttpContractError("GENERATED_ASSET_TASK_NOT_SUCCEEDED", status_code=409)
            if (
                generated_asset.task_id != task_id
                or generated_asset_id not in task.output_asset_ids
                or parameters.get("storyboard_id") != storyboard.storyboard_id
                or parameters.get("shot_id") != target_id
                or task_id not in _recorded_shot_tasks(storyboard, {target_id})[target_id]
            ):
                raise HttpContractError("GENERATED_ASSET_SCOPE_MISMATCH", status_code=409)
            await asyncio.to_thread(
                _verify_generated_artifact,
                artifact_path,
                generated_asset.size_bytes,
                generated_asset.content_sha256,
            )
            result_value = dependencies.service.replace_shot_media(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=_expected_version(request, payload),
                shot_id=_required_text(body, "targetId"),
                new_media_id=generated_asset_id,
                reason="generation_output_adopted",
                media_type=task.request.media_type.value,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
                allow_frozen_execution=True,
            )
            persisted = dependencies.service.get_storyboard(context, result_value.storyboard.storyboard_id)
            adopted = next(item for item in persisted.shots if item.shot_id == _required_text(body, "targetId"))
            return _action_response(
                context,
                {"shot": project_shot(persisted, adopted), "message": "生成结果已采用为镜头新版本"},
                replayed=result_value.replayed,
                version=persisted.version,
            )
        storyboard = (
            dependencies.service.get_storyboard(context, _required_text(payload, "storyboardId"))
            if action in {"confirmStoryboard", "restoreStoryboardVersion"}
            else _storyboard_for_shots(_all_storyboards(dependencies, context), _action_shot_ids(action, body, payload))
        )
        expected_version = _expected_version(request, payload)
        if action == "batchUpdate":
            result_value = dependencies.service.batch_edit(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                edits=_batch_edits(payload),
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        elif action == "reorder":
            result_value = dependencies.service.reorder_shots(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                ordered_shot_ids=_string_list(payload.get("orderedShotIds"), code="ORDERED_SHOT_IDS_REQUIRED"),
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        elif action == "splitShot":
            result_value = dependencies.service.split_shot(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                shot_id=_required_text(body, "targetId"),
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        elif action == "mergeShots":
            result_value = dependencies.service.merge_shots(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                shot_ids=_string_list(payload.get("selectedShotIds"), code="ITEM_IDS_REQUIRED"),
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        elif action == "savePrompt":
            prompt_text = _required_text(payload, "prompt")
            negative_prompt = str(payload.get("negativePrompt") or "")
            template_id = str(payload.get("templateId") or "") or None
            variables = _string_mapping(payload.get("variables"))
            adapter_version = None
            if template_id:
                repository = dependencies.prompt_repository
                template = None if repository is None else repository.get(context.scope, template_id)
                if template is None or template.archived_at is not None:
                    raise HttpContractError("PROMPT_TEMPLATE_NOT_FOUND", status_code=404)
                adapter_version = next(iter(template.model_adapter_versions), None)
                prompt_text, negative_prompt = template.render(variables, adapter_version=adapter_version)
            result_value = dependencies.service.batch_edit(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                edits=(
                    ShotEdit(
                        shot_id=_required_text(body, "targetId"),
                        prompt=prompt_text,
                        negative_prompt=negative_prompt,
                        prompt_template_id=template_id,
                        prompt_variables=variables,
                        prompt_model_adapter_version=adapter_version,
                    ),
                ),
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        elif action == "selectStoryboardCandidate":
            verified_execution = storyboard.status is StoryboardStatus.FROZEN
            if verified_execution:
                generation = dependencies.generation_runtime
                if generation is None:
                    raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
                candidate_id = _required_text(payload, "candidateId")
                trusted = TrustedWorkspaceContext(
                    tenant_id=context.tenant_id,
                    workspace_id=context.workspace_id,
                    actor_id=context.actor_id,
                    request_id=context.request_id,
                    permissions=context.permissions,
                    role="",
                )
                try:
                    generated_asset, artifact_path = await generation.generated_artifact_file(
                        trusted, context.project_id, candidate_id
                    )
                    task = await generation.get_task(trusted, context.project_id, generated_asset.task_id)
                except (GenerationRuntimeUnavailable, RuntimeError, LookupError) as error:
                    raise HttpContractError("GENERATED_ASSET_NOT_FOUND", status_code=404) from error
                if (
                    task.status is not TaskStatus.SUCCEEDED
                    or candidate_id not in task.output_asset_ids
                    or task.request.parameters.get("storyboard_id") != storyboard.storyboard_id
                    or task.request.parameters.get("shot_id") != _required_text(body, "targetId")
                ):
                    raise HttpContractError("GENERATED_ASSET_SCOPE_MISMATCH", status_code=409)
                await asyncio.to_thread(
                    _verify_generated_artifact,
                    artifact_path,
                    generated_asset.size_bytes,
                    generated_asset.content_sha256,
                )
            result_value = dependencies.service.select_shot_candidate(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                shot_id=_required_text(body, "targetId"),
                candidate_id=_required_text(payload, "candidateId"),
                idempotency_key=request.headers.get("Idempotency-Key", ""),
                allow_frozen_execution=verified_execution,
            )
        elif action == "restoreVersion":
            result_value = dependencies.service.restore_shot_version(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                shot_id=_required_text(body, "targetId"),
                source_version=_version_from_id(_required_text(payload, "versionId")),
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        elif action == "runQualityCheck":
            result_value = dependencies.service.run_quality_check(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        elif action == "restoreStoryboardVersion":
            result_value = dependencies.service.restore_storyboard_version(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                source_version=_version_from_id(_required_text(payload, "versionId")),
                idempotency_key=request.headers.get("Idempotency-Key", ""),
                reason=_required_text(payload, "reason"),
            )
        elif action == "replaceShot":
            result_value = dependencies.service.replace_shot_media(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                shot_id=_required_text(body, "targetId"),
                new_media_id=_required_text(payload, "candidateId"),
                reason=str(payload.get("reason") or "candidate_selection"),
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        elif action == "confirmStoryboard":
            result_value = dependencies.service.freeze_storyboard(
                context,
                storyboard_id=storyboard.storyboard_id,
                expected_version=expected_version,
                idempotency_key=request.headers.get("Idempotency-Key", ""),
            )
        else:
            raise HttpContractError("UNSUPPORTED_SHOT_ACTION")
        # 所有写操作均从领域服务重新读取最终持久化状态，再投影给前端。
        persisted = dependencies.service.get_storyboard(context, result_value.storyboard.storyboard_id)
        if action in {"batchUpdate", "reorder", "splitShot", "mergeShots"}:
            changed_ids = _string_list(
                (
                    payload.get("itemIds")
                    if action == "batchUpdate"
                    else payload.get("orderedShotIds")
                    if action == "reorder"
                    else payload.get("selectedShotIds")
                    if action == "mergeShots"
                    else [body.get("targetId")]
                ),
                code="ITEM_IDS_REQUIRED" if action != "reorder" else "ORDERED_SHOT_IDS_REQUIRED",
            )
            return _action_response(
                context,
                {
                    "shots": [project_shot(persisted, shot) for shot in persisted.shots],
                    "batch": _batch(
                        request.headers.get("Idempotency-Key", ""), changed_ids, context.request_id, persisted.version
                    ),
                },
                replayed=result_value.replayed,
                version=persisted.version,
            )
        if action == "runQualityCheck":
            return _action_response(
                context,
                {
                    "shots": [project_shot(persisted, shot) for shot in persisted.shots],
                    "qualityPolicy": dependencies.service.quality_policy_descriptor(),
                    "issues": [
                        issue for shot in persisted.shots for issue in project_shot(persisted, shot)["qualityIssues"]
                    ],
                },
                replayed=result_value.replayed,
                version=persisted.version,
            )
        shot_id = (
            _required_text(body, "targetId")
            if action in {"replaceShot", "savePrompt", "selectStoryboardCandidate", "restoreVersion"}
            else None
        )
        data: dict[str, object] = (
            {"shots": [project_shot(persisted, shot) for shot in persisted.shots]}
            if shot_id is None
            else {"shot": project_shot(persisted, next(shot for shot in persisted.shots if shot.shot_id == shot_id))}
        )
        return _action_response(context, data, replayed=result_value.replayed, version=persisted.version)

    @result.get("/projects/{project_id}/storyboards/{storyboard_id}/versions/compare")
    async def compare_versions(request: Request, project_id: str, storyboard_id: str):
        context = await _access_context(request, project_id, dependencies)
        comparison = dependencies.service.compare_versions(
            context,
            storyboard_id=storyboard_id,
            baseline_version=_positive_query(request, "baselineVersion"),
            candidate_version=_positive_query(request, "candidateVersion"),
        )
        return {
            "data": {
                "baselineVersion": comparison.baseline_version,
                "candidateVersion": comparison.candidate_version,
                "changedShotIds": list(comparison.changed_shot_ids),
                "fieldsByShot": {key: list(value) for key, value in comparison.fields_by_shot.items()},
            },
            "meta": {"requestId": context.request_id},
        }

    @result.post("/uploads")
    async def create_upload(request: Request):
        trusted = await _trusted_context(request, dependencies)
        _require_permission(trusted.permissions, "shot.manage")
        body = await _json_object(request)
        payload = _object(body.get("payload"), code="INVALID_ACTION_PAYLOAD")
        project_id = _required_text(payload, "projectId")
        await _authorize_project_scope(dependencies.project_scope_authorizer, trusted, project_id)
        context = _access_context_from_trusted(trusted, project_id)
        upload = dependencies.upload_store.create(
            context,
            filename=_required_text(payload, "fileName"),
            media_type=str(payload.get("mediaType") or "application/octet-stream"),
            size_bytes=_non_negative_payload_integer(payload, "sizeBytes"),
            content_sha256=_sha256_payload(payload, "sha256"),
            idempotency_key=request.headers.get("Idempotency-Key", ""),
        )
        return _action_response_for_request_id(
            trusted.request_id,
            {
                "uploadId": upload.upload_id,
                "uploadUrl": f"/api/v1/projects/{context.project_id}/storyboard-uploads/{upload.upload_id}/content",
            },
        )

    @result.put("/projects/{project_id}/storyboard-uploads/{upload_id}/content", status_code=204)
    async def put_upload(project_id: str, upload_id: str, request: Request):
        context = await _access_context(request, project_id, dependencies)
        _require_manage(context)
        if not dependencies.upload_store.put(context, upload_id, await request.body()):
            raise HttpContractError("UPLOAD_NOT_FOUND", status_code=404)
        return Response(status_code=204)

    @result.post("/projects/{project_id}/uploads/{upload_id}/complete")
    async def complete_upload(project_id: str, upload_id: str, request: Request):
        context = await _access_context(request, project_id, dependencies)
        _require_manage(context)
        if not dependencies.upload_store.complete(
            context, upload_id, idempotency_key=request.headers.get("Idempotency-Key", "")
        ):
            raise HttpContractError("UPLOAD_NOT_FOUND", status_code=404)
        return _action_response_for_request_id(context.request_id, {"uploadId": upload_id, "status": "succeeded"})

    @result.get("/projects/{project_id}/storyboard-exports/{export_id}")
    async def download_export(project_id: str, export_id: str, request: Request):
        context = await _access_context(request, project_id, dependencies)
        _require_permission(context.permissions, "shot.view")
        exported = dependencies.upload_store.get_export(context, export_id)
        if exported is None:
            raise HttpContractError("EXPORT_NOT_FOUND", status_code=404)
        content, media_type, filename = exported
        return Response(
            content=content,
            media_type=media_type,
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    return result


async def _visual_choice(
    dependencies: StoryboardHttpDependencies,
    context: AccessContext,
    trusted: TrustedWorkspaceContext,
    board: Storyboard,
    shot: Shot,
    ref: AssetReference,
    preferred: str | None,
    preferred_source: str | None = None,
    *,
    include_options: bool = False,
) -> dict[str, object]:
    if ref.kind == AssetKind.VOICE:
        return {"id": ref.asset_id, "reason": "voice"}
    if not {"asset.view", "generation.view"}.issubset(context.permissions):
        return {"id": ref.asset_id, "reason": "permission"}
    runtime = dependencies.generation_runtime
    if runtime is None:
        raise HttpContractError("GENERATION_RUNTIME_UNAVAILABLE", status_code=503)
    single = _shot_generation_request(context, board, shot, "image", board.version, shot.prompt or "preview", [ref], [])
    try:
        row = await runtime.shot_image_choice(
            trusted, single, preferred, preferred_source, include_options=include_options
        )
    except GenerationRuntimeUnavailable as error:
        raise HttpContractError(error.code, status_code=503) from error
    options = row.get("options")
    sources = (
        {row.get("sourceProject"), *(item.get("sourceProject") for item in options if isinstance(item, dict))}
        if isinstance(options, list)
        else {row.get("sourceProject")}
    )
    for source in sources:
        if not isinstance(source, str) or source == context.project_id:
            continue
        try:
            await _authorize_project_scope(dependencies.project_scope_authorizer, trusted, source)
        except HttpContractError:
            return {"id": ref.asset_id, "reason": "permission"}
    return row


async def _episode_image_reuse_options(
    dependencies: StoryboardHttpDependencies,
    context: AccessContext,
    trusted: TrustedWorkspaceContext,
    board: Storyboard,
    missing: Mapping[str, tuple[Shot, AssetReference]],
    parallel: asyncio.Semaphore,
) -> dict[str, list[dict[str, object]]]:
    if not missing or dependencies.asset_identities is None:
        return {}
    identities = await asyncio.to_thread(dependencies.asset_identities, context)
    matches = identity_matches(identities)
    anchors = {identity.anchor for identity in identities.values() if identity.anchor}
    suggestions: dict[str, list[str]] = {}
    sources: dict[str, tuple[Shot, AssetReference]] = {}
    for asset_id, (shot, reference) in missing.items():
        identity = identities.get(asset_id)
        if (
            identity is None
            or identity.anchor
            or asset_id in anchors
            or reference.kind not in {AssetKind.CHARACTER, AssetKind.SCENE, AssetKind.PROP}
        ):
            continue
        candidates = {
            candidate
            for name in identity.names
            if identity_name(name)
            for candidate in matches.get((identity.kind, identity_name(name)), ())
        } - {asset_id}
        for candidate in sorted(candidates):
            source = identities[candidate]
            if source.anchor is not None or source.version_id is None:
                continue
            suggestions.setdefault(asset_id, []).append(candidate)
            sources.setdefault(candidate, (shot, AssetReference(candidate, source.version_id, reference.kind)))

    async def check(asset_id: str, shot: Shot, reference: AssetReference) -> tuple[str, dict[str, object]]:
        async with parallel:
            row = await _visual_choice(dependencies, context, trusted, board, shot, reference, None)
        output_id, source_project, version = row.get("outputId"), row.get("sourceProject"), row.get("version")
        if (
            not row.get("selection")
            or not isinstance(output_id, str)
            or not isinstance(source_project, str)
            or not isinstance(version, int)
        ):
            return asset_id, {}
        identity = identities[asset_id]
        return asset_id, {
            "id": asset_id,
            "name": identity.name,
            "description": identity.description,
            "profileVersionId": identity.version_id,
            "version": version,
            "outputId": output_id,
            "sourceProject": source_project,
        }

    verified = dict(await asyncio.gather(*(check(asset_id, shot, ref) for asset_id, (shot, ref) in sources.items())))
    return {
        asset_id: [
            {
                **verified[candidate],
                "match": (
                    "sameName"
                    if identity_name(identities[asset_id].name) == identity_name(identities[candidate].name)
                    else "alias"
                ),
            }
            for candidate in candidates
            if verified[candidate]
        ]
        for asset_id, candidates in suggestions.items()
    }


async def _episode_image_needs(
    dependencies: StoryboardHttpDependencies,
    context: AccessContext,
    trusted: TrustedWorkspaceContext,
    board: Storyboard,
) -> dict[str, object]:
    remaining = [shot for shot in board.shots if shot.selected_media_id is None]
    names = await _page_asset_names([(board, shot) for shot in remaining], context, dependencies) or {}
    uses: dict[str, list[tuple[Shot, AssetReference, bool]]] = {}
    first_use: dict[AssetReference, Shot] = {}
    for shot in remaining:
        per_shot: dict[str, set[AssetReference]] = {}
        for ref in shot.asset_references:
            if ref.kind != AssetKind.VOICE:
                per_shot.setdefault(ref.asset_id, set()).add(ref)
        for asset_id, refs in per_shot.items():
            ref = min(refs, key=lambda item: (item.asset_version_id, item.kind.value))
            conflict = len(refs) > 1
            uses.setdefault(asset_id, []).append((shot, ref, conflict))
            if not conflict:
                first_use.setdefault(ref, shot)

    parallel = asyncio.Semaphore(6)

    async def check(ref: AssetReference, shot: Shot) -> tuple[AssetReference, dict[str, object]]:
        async with parallel:
            result = await _visual_choice(dependencies, context, trusted, board, shot, ref, None)
        return ref, result

    verified = dict(await asyncio.gather(*(check(ref, shot) for ref, shot in first_use.items())))
    items = []
    missing_only: dict[str, tuple[Shot, AssetReference]] = {}
    for asset_id, appearances in uses.items():
        name = names.get(asset_id, "")
        asset_kind = appearances[0][1].kind
        ready: list[dict[str, object]] = []
        missing: list[dict[str, object]] = []
        attention: list[dict[str, object]] = []
        close_up = False
        for shot, ref, conflict in appearances:
            source = verified.get(ref, {}) if not conflict else {"reason": "conflict"}
            link = {"id": shot.shot_id, "number": shot.shot_number}
            name = name or str(source.get("name") or "")
            if source.get("selection"):
                ready.append({**link, "version": source.get("version"), "sourceName": source.get("sourceName")})
            elif source.get("reason") == "missing":
                missing.append(link)
                framing = (shot.shot_size or "").casefold()
                close_up = close_up or bool(
                    name
                    and name.casefold() in shot.prompt.casefold()
                    and any(word in framing for word in ("特写", "close-up", "close up", "cận cảnh"))
                )
            else:
                attention.append({**link, "reason": source.get("reason") or "unavailable"})
        priority = (
            "cast"
            if asset_kind == AssetKind.CHARACTER
            else "location"
            if asset_kind == AssetKind.SCENE
            else "closeUp"
            if close_up
            else "recurring"
            if len(appearances) > 1
            else "optional"
        )
        if missing and not ready and not attention:
            missing_only[asset_id] = appearances[0][:2]
        items.append(
            {
                "id": asset_id,
                "name": name,
                "type": asset_kind.value,
                "priority": priority,
                "ready": ready,
                "missing": missing,
                "attention": attention,
            }
        )
    reuse = await _episode_image_reuse_options(dependencies, context, trusted, board, missing_only, parallel)
    for item in items:
        if options := reuse.get(str(item["id"])):
            item["reuseOptions"] = options
    return {
        "board": {"id": board.storyboard_id, "version": board.version},
        "shots": len(board.shots),
        "remaining": len(remaining),
        "items": items,
    }


def _visual_inputs(value: object, shot: Shot, mode: str) -> list[dict[str, str]] | None:
    if value is None:
        return None
    linked = {item.asset_id for item in shot.asset_references if item.kind != AssetKind.VOICE}
    if mode != "visual" or not isinstance(value, list) or not value or len(value) > len(linked):
        raise HttpContractError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
    result = []
    sources = set()
    for item in value:
        if (
            not isinstance(item, dict)
            or set(item) - {"role", "sourceAssetId"} != {"id", "versionId", "digest", "mediaDigest"}
            or not all(isinstance(v, str) for v in item.values())
            or "role" in item
            and (not item["role"].strip() or len(item["role"]) > 160)
            or item["id"] not in linked
            or not 0 < len(item["versionId"]) <= 128
            or "sourceAssetId" in item
            and (not 0 < len(item["sourceAssetId"]) <= 128 or item["id"] == item["sourceAssetId"])
            or item.get("sourceAssetId", item["id"]) in sources
            or not all(re.fullmatch(r"[0-9a-f]{64}", item[key]) for key in ("digest", "mediaDigest"))
        ):
            raise HttpContractError("GENERATION_INPUT_ASSET_REFERENCE_INVALID")
        linked.remove(item["id"])
        sources.add(item.get("sourceAssetId", item["id"]))
        result.append(dict(sorted(item.items())))
    return result


_SHOT_OUTPUT_RATIOS = ("9:16", "16:9", "1:1")


def _shot_generation_request(
    context: AccessContext,
    storyboard: Storyboard,
    shot: Shot,
    media_type: str,
    source_version: int,
    prompt: str,
    references: Sequence[AssetReference],
    reference_ids: Sequence[str],
    visual_inputs: list[dict[str, str]] | None = None,
    output_aspect_ratio: str | None = None,
    production_trace: dict[str, object] | None = None,
    *,
    ai_options: dict[str, JsonValue] | None = None,
    operation: ShotMediaOperation | None = None,
) -> GenerationRequest:
    selectors = (
        tuple(
            GenerationAssetReference(asset_id=item.asset_id, asset_version_id=item.asset_version_id)
            for item in references
        )
        if visual_inputs is None
        else tuple(
            GenerationAssetReference(
                asset_id=item.get("sourceAssetId", item["id"]),
                asset_version_id=item["versionId"],
                asset_content_sha256=item["digest"],
            )
            for item in visual_inputs
        )
    )
    return GenerationRequest(
        workspace_id=context.workspace_id,
        project_id=context.project_id,
        media_type=MediaType(media_type),
        capability=operation.capability
        if operation
        else "image_generation"
        if media_type == "image"
        else "video_generation",
        ai_options=ai_options or None,
        prompt=prompt,
        parameters={
            "storyboard_id": storyboard.storyboard_id,
            "storyboard_version": source_version,
            "shot_id": shot.shot_id,
            **({"negative_prompt": shot.negative_prompt} if shot.negative_prompt else {}),
            "prompt_template_id": shot.prompt_template_id,
            "prompt_model_adapter_version": shot.prompt_model_adapter_version,
            "duration_ms": (operation.renderDurationMs or operation.endMs - operation.startMs)
            if operation and operation.endMs is not None and operation.startMs is not None
            else shot.duration_ms,
            **({"shot_operation": operation.payload()} if operation else {}),
            **(
                {
                    "shot_reference_roles": {
                        item.get("sourceAssetId", item["id"]): item["role"]
                        for item in visual_inputs
                        if item.get("role")
                    }
                }
                if visual_inputs and any(item.get("role") for item in visual_inputs)
                else {}
            ),
            **({"aspect_ratio": output_aspect_ratio} if output_aspect_ratio is not None else {}),
            **(
                {"storyboard_creative_trace": cast(JsonValue, production_trace)} if production_trace is not None else {}
            ),
        },
        input_asset_ids=ordered_inputs([item.asset_id for item in selectors], list(reference_ids), operation),
        input_asset_references=selectors,
    )


def create_unavailable_storyboard_router(code: str = "STORYBOARD_RUNTIME_UNAVAILABLE") -> APIRouter:
    """Keep the M05 surface deterministic when deployment prerequisites are absent."""
    result = APIRouter(route_class=StoryboardContractRoute)

    async def unavailable(request: Request) -> JSONResponse:
        return _error_response(request, code, 503, {})

    result.add_api_route("/projects/{project_id}/shots", unavailable, methods=["GET"])
    result.add_api_route("/projects/{project_id}/shots/image-needs", unavailable, methods=["GET"])
    result.add_api_route("/projects/{project_id}/shots/{shot_id}", unavailable, methods=["GET"])
    result.add_api_route(
        "/projects/{project_id}/storyboards/{storyboard_id}/shots/{shot_id}/generation-receipt",
        unavailable,
        methods=["GET", "POST"],
    )
    result.add_api_route("/projects/{project_id}/shots/actions", unavailable, methods=["POST"])
    result.add_api_route(
        "/projects/{project_id}/prompt-templates",
        unavailable,
        methods=["GET"],
        operation_id="unavailable_prompt_templates_get",
    )
    result.add_api_route(
        "/projects/{project_id}/prompt-templates",
        unavailable,
        methods=["POST"],
        operation_id="unavailable_prompt_templates_post",
    )
    result.add_api_route(
        "/projects/{project_id}/prompt-templates/{prompt_id}",
        unavailable,
        methods=["PUT"],
        operation_id="unavailable_prompt_template_put",
    )
    result.add_api_route(
        "/projects/{project_id}/prompt-templates/{prompt_id}",
        unavailable,
        methods=["DELETE"],
        operation_id="unavailable_prompt_template_delete",
    )
    result.add_api_route("/projects/{project_id}/storyboard-audit", unavailable, methods=["GET"])
    result.add_api_route(
        "/projects/{project_id}/storyboards/{storyboard_id}/versions/compare", unavailable, methods=["GET"]
    )
    result.add_api_route(
        "/projects/{project_id}/storyboards/{storyboard_id}/shots/{shot_id}/continuity",
        unavailable,
        methods=["GET", "POST"],
    )
    result.add_api_route("/uploads", unavailable, methods=["POST"])
    result.add_api_route("/projects/{project_id}/storyboard-uploads/{upload_id}/content", unavailable, methods=["PUT"])
    result.add_api_route("/projects/{project_id}/uploads/{upload_id}/complete", unavailable, methods=["POST"])
    result.add_api_route("/projects/{project_id}/storyboard-exports/{export_id}", unavailable, methods=["GET"])
    return result


class _ConfiguredDependencies:
    def __getattr__(self, name: str) -> object:
        if _configured_dependencies is None:
            raise RuntimeError("STORYBOARD_HTTP_DEPENDENCIES_NOT_CONFIGURED")
        return getattr(_configured_dependencies, name)


def configure_storyboard_http(dependencies: StoryboardHttpDependencies) -> APIRouter:
    global _configured_dependencies
    _configured_dependencies = dependencies
    return router


router = create_storyboard_router(cast(StoryboardHttpDependencies, _ConfiguredDependencies()))


async def _access_context(
    request: Request,
    project_id: str,
    dependencies: StoryboardHttpDependencies,
) -> AccessContext:
    trusted = await _trusted_context(request, dependencies)
    await _authorize_project_scope(dependencies.project_scope_authorizer, trusted, project_id)
    return _access_context_from_trusted(trusted, project_id)


def _access_context_from_trusted(trusted: TrustedWorkspaceContext, project_id: str) -> AccessContext:
    return AccessContext(
        tenant_id=trusted.tenant_id,
        workspace_id=trusted.workspace_id,
        project_id=project_id,
        actor_id=trusted.actor_id,
        request_id=trusted.request_id,
        permissions=trusted.permissions,
    )


async def _authorize_project_scope(
    authorizer: ProjectScopeAuthorizer | None, trusted: TrustedWorkspaceContext, project_id: str
) -> None:
    if authorizer is None:
        raise HttpContractError("PROJECT_SCOPE_AUTHORIZATION_UNAVAILABLE", status_code=503)
    try:
        allowed = authorizer(trusted, project_id)
        if inspect.isawaitable(allowed):
            allowed = await allowed
    except HttpContractError:
        raise
    except Exception as error:
        raise HttpContractError("PROJECT_SCOPE_AUTHORIZATION_UNAVAILABLE", status_code=503) from error
    if not allowed:
        raise HttpContractError("PROJECT_NOT_FOUND", status_code=404)


async def _trusted_context(request: Request, dependencies: StoryboardHttpDependencies) -> TrustedWorkspaceContext:
    resolver = dependencies.trusted_context_resolver
    if resolver is None:
        raise HttpContractError("IDENTITY_CONTEXT_UNAVAILABLE", status_code=503)
    resolved: object = resolver(request)
    if inspect.isawaitable(resolved):
        resolved = await resolved
    if not isinstance(resolved, TrustedWorkspaceContext):
        raise HttpContractError("IDENTITY_CONTEXT_INVALID", status_code=503)
    return resolved


def _all_storyboards(dependencies: StoryboardHttpDependencies, context: AccessContext) -> tuple[Storyboard, ...]:
    result: list[Storyboard] = []
    offset = 0
    while True:
        page = dependencies.service.list_storyboards(context, offset=offset, limit=200)
        result.extend(page.items)
        offset += len(page.items)
        if offset >= page.total or not page.items:
            return tuple(result)


async def _page_asset_names(
    page: Sequence[tuple[Storyboard, Shot]], context: AccessContext, dependencies: StoryboardHttpDependencies
) -> dict[str, str] | None:
    if dependencies.asset_names is None:
        return None
    identifiers = {ref.asset_id for _, shot in page for ref in shot.asset_references}
    if "asset.view" not in context.permissions or not identifiers:
        return {}
    return await asyncio.to_thread(dependencies.asset_names, context, identifiers)


def _matches(
    storyboard: Storyboard,
    shot: Shot,
    search: str,
    status: str | None,
    has_issues: bool | None,
) -> bool:
    if search and search not in f"{shot.shot_id}\n{shot.shot_number}\n{shot.prompt}".casefold():
        return False
    if status and status not in {storyboard.status.value, shot.generation_status.value}:
        return False
    return has_issues is None or bool(shot.quality_issues) is has_issues


async def _json_object(request: Request) -> Mapping[str, object]:
    try:
        value = await request.json()
    except ValueError as error:
        raise HttpContractError("INVALID_JSON") from error
    return _object(value, code="INVALID_REQUEST_BODY")


def _object(value: object, *, code: str) -> Mapping[str, object]:
    if not isinstance(value, Mapping):
        raise HttpContractError(code)
    return cast(Mapping[str, object], value)


def _required_text(value: Mapping[str, object], key: str) -> str:
    raw = value.get(key)
    if not isinstance(raw, str) or not raw.strip():
        raise HttpContractError(f"{key.upper()}_REQUIRED")
    return raw


def _non_negative_payload_integer(value: Mapping[str, object], key: str) -> int:
    raw = value.get(key)
    if not isinstance(raw, int) or isinstance(raw, bool) or raw < 0:
        raise HttpContractError(f"{key.upper()}_REQUIRED")
    return raw


def _sha256_payload(value: Mapping[str, object], key: str) -> str:
    raw = _required_text(value, key).lower()
    if len(raw) != 64 or any(character not in "0123456789abcdef" for character in raw):
        raise HttpContractError(f"INVALID_{key.upper()}")
    return raw


def _string_list(value: object, *, code: str) -> tuple[str, ...]:
    if not isinstance(value, list) or not value or any(not isinstance(item, str) or not item.strip() for item in value):
        raise HttpContractError(code)
    return tuple(cast(str, item) for item in value)


def _optional_string_list(value: object, *, code: str) -> tuple[str, ...]:
    if value is None:
        return ()
    if not isinstance(value, list) or any(not isinstance(item, str) or not item.strip() for item in value):
        raise HttpContractError(code)
    result = tuple(cast(str, item) for item in value)
    if len(result) != len(set(result)):
        raise HttpContractError(code)
    return result


def _storyboard_for_shots(storyboards: Sequence[Storyboard], shot_ids: Sequence[str]) -> Storyboard:
    matched = [
        storyboard for storyboard in storyboards if set(shot_ids).issubset({shot.shot_id for shot in storyboard.shots})
    ]
    if not matched:
        raise HttpContractError("SHOT_NOT_FOUND", status_code=404)
    if len(matched) != 1:
        raise HttpContractError("SHOTS_MUST_SHARE_STORYBOARD")
    return matched[0]


def _expected_version(request: Request, payload: Mapping[str, object]) -> int:
    header = request.headers.get("If-Match")
    value: object = header.strip().strip('"') if header is not None else payload.get("baseVersion")
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return value
    if isinstance(value, str) and value.isdigit() and int(value) > 0:
        return int(value)
    raise HttpContractError("EXPECTED_VERSION_REQUIRED")


def _batch_edits(payload: Mapping[str, object]) -> tuple[ShotEdit, ...]:
    changes = {
        key: value
        for key, value in _object(payload.get("changes"), code="CHANGES_REQUIRED").items()
        if key not in {"modelPolicy", "costTier"}
    }
    permitted = {
        "shotNo": "shot_number",
        "shotSize": "shot_size",
        "durationMs": "duration_ms",
        "dialogue": "dialogue",
        "cameraMove": "camera_movement",
        "prompt": "prompt",
        "assetReferences": "asset_references",
    }
    unexpected = set(changes) - set(permitted)
    if unexpected:
        raise HttpContractError("UNSUPPORTED_BATCH_CHANGE", details={"fields": sorted(unexpected)})
    if not changes:
        raise HttpContractError("CHANGES_REQUIRED")
    translated = {
        permitted[key]: _asset_references(value) if key == "assetReferences" else value
        for key, value in changes.items()
    }
    try:
        return tuple(
            ShotEdit(shot_id=shot_id, **translated)
            for shot_id in _string_list(payload.get("itemIds"), code="ITEM_IDS_REQUIRED")
        )
    except TypeError as error:
        raise HttpContractError("INVALID_BATCH_CHANGE") from error


def _asset_references(value: object) -> tuple[AssetReference, ...]:
    if not isinstance(value, list):
        raise HttpContractError("INVALID_ASSET_REFERENCES")
    result: list[AssetReference] = []
    for raw in value:
        item = _object(raw, code="INVALID_ASSET_REFERENCE")
        try:
            result.append(
                AssetReference(
                    asset_id=_required_text(item, "id"),
                    asset_version_id=_required_text(item, "versionId"),
                    kind=AssetKind(_required_text(item, "type")),
                )
            )
        except ValueError as error:
            raise HttpContractError("INVALID_ASSET_REFERENCE_TYPE") from error
    if len({(item.asset_id, item.asset_version_id) for item in result}) != len(result):
        raise HttpContractError("DUPLICATE_ASSET_REFERENCE")
    return tuple(result)


def _string_mapping(value: object) -> dict[str, str]:
    if value is None:
        return {}
    mapping = _object(value, code="INVALID_PROMPT_VARIABLE_VALUES")
    if not all(isinstance(item, str) for item in mapping.values()):
        raise HttpContractError("INVALID_PROMPT_VARIABLE_VALUES")
    return {key: str(item) for key, item in mapping.items()}


def _optional_text(value: Mapping[str, object], key: str) -> str | None:
    raw = value.get(key)
    if raw is None or raw == "":
        return None
    if not isinstance(raw, str) or not raw.strip():
        raise HttpContractError(f"INVALID_{key.upper()}")
    return raw


def _generation_task(task: object, context: AccessContext) -> dict[str, object]:
    task_id = str(getattr(task, "task_id"))
    status = getattr(getattr(task, "status"), "value", str(getattr(task, "status")))
    return {
        "taskId": task_id,
        "projectId": context.project_id,
        "status": status,
        "statusUrl": f"/api/v1/generation-tasks/{task_id}?projectId={context.project_id}",
        "requestId": context.request_id,
    }


def _recorded_shot_tasks(board: Storyboard, shot_ids: set[str]) -> dict[str, dict[str, None]]:
    """Only task bindings written to this board can supply a selectable candidate."""
    bound: dict[str, dict[str, None]] = {shot_id: {} for shot_id in shot_ids}
    for version in board.versions:
        if version.action != "storyboard.shot_generation_requested":
            continue
        for item in version.shots:
            if item.shot_id in bound and item.generation_task_id:
                bound[item.shot_id][item.generation_task_id] = None
    for item in board.shots:
        if item.shot_id in bound:
            if item.generation_task_id:
                bound[item.shot_id][item.generation_task_id] = None
            bound[item.shot_id].update(dict.fromkeys(item.imported_media_task_ids))
    return bound


def _output_candidates(task: GenerationTask, project_id: str) -> list[dict[str, str]]:
    return (
        [
            {
                "id": asset_id,
                "taskId": task.task_id,
                "mediaType": task.request.media_type.value,
                "mediaUrl": f"/api/v1/generation-assets/{asset_id}/content?projectId={project_id}",
                **(
                    {"source": "manual", "fileName": task.request.prompt}
                    if task.request.capability == "media_import"
                    else {}
                ),
            }
            for asset_id in task.output_asset_ids
        ]
        if task.status is TaskStatus.SUCCEEDED
        else []
    )


async def _past_shot_outputs(
    page: Sequence[tuple[Storyboard, Shot]],
    context: AccessContext,
    dependencies: StoryboardHttpDependencies,
) -> dict[tuple[str, str], list[dict[str, str]] | None]:
    runtime = dependencies.generation_runtime
    if not page or runtime is None:
        return {}
    boards = {board.storyboard_id: board for board, _ in page}
    latest = {(board.storyboard_id, shot.shot_id): shot.generation_task_id for board, shot in page}
    previous: dict[tuple[str, str], list[str]] = {}
    for board_id, board in boards.items():
        shot_ids = {shot_id for current_id, shot_id in latest if current_id == board_id}
        for shot_id, recorded in _recorded_shot_tasks(board, shot_ids).items():
            key = (board_id, shot_id)
            older = [task_id for task_id in recorded if task_id != latest[key]]
            if older:
                previous[key] = older
    if not previous:
        return {}
    trusted = TrustedWorkspaceContext(
        tenant_id=context.tenant_id,
        workspace_id=context.workspace_id,
        actor_id=context.actor_id,
        request_id=context.request_id,
        permissions=context.permissions,
        role="",
    )
    try:
        completed = await runtime.completed_outputs(
            trusted, context.project_id, {task_id for ids in previous.values() for task_id in ids}
        )
    except (GenerationRuntimeUnavailable, RuntimeError, LookupError):
        return dict.fromkeys(previous, None)
    return {
        (board_id, shot_id): [
            candidate
            for task_id in ids
            if (task := completed.get(task_id)) is not None
            and task.request.parameters.get("storyboard_id") == board_id
            and task.request.parameters.get("shot_id") == shot_id
            for candidate in _output_candidates(task, context.project_id)
        ]
        for (board_id, shot_id), ids in previous.items()
    }


async def _unaccepted_reservation(
    dependencies: StoryboardHttpDependencies, context: AccessContext, prior: Mapping[str, object]
) -> str | None:
    key = prior.get("idempotency_key")
    runtime = dependencies.generation_runtime
    if (
        prior.get("state") != "pending"
        or prior.get("dispatch_token")
        or not isinstance(key, str)
        or runtime is None
        or runtime.repository is None
    ):
        return None
    task = await runtime.repository.get_by_idempotency_scope(
        f"{context.workspace_id}:{key}", project_id=context.project_id
    )
    return key if task is None else None


async def _with_generation_facts(
    projected: dict[str, object],
    context: AccessContext,
    dependencies: StoryboardHttpDependencies,
    past_outputs: list[dict[str, str]] | None,
    submission: Mapping[str, object] | None = None,
) -> dict[str, object]:
    if submission and submission.get("state") == "pending":
        try:
            projected["generationPendingReplaceable"] = bool(
                await _unaccepted_reservation(dependencies, context, submission)
            )
        except (GenerationRuntimeUnavailable, LookupError, RuntimeError, SQLAlchemyError):
            projected["generationPendingReplaceable"] = False
    if past_outputs is None:
        projected["generationHistoryUnavailable"] = True
    elif past_outputs:
        projected["generatedCandidates"] = past_outputs
    task_id = projected.get("generationTaskId")
    runtime = dependencies.generation_runtime
    if not isinstance(task_id, str) or not task_id or runtime is None:
        return projected
    trusted = TrustedWorkspaceContext(
        tenant_id=context.tenant_id,
        workspace_id=context.workspace_id,
        actor_id=context.actor_id,
        request_id=context.request_id,
        permissions=context.permissions,
        role="",
    )
    try:
        task = await runtime.get_task(trusted, context.project_id, task_id)
    except (GenerationRuntimeUnavailable, RuntimeError, LookupError):
        return projected
    enriched = {
        **projected,
        "generatedCandidates": [*(past_outputs or []), *_output_candidates(task, context.project_id)],
        "generationStatus": task.status.value,
        "generationMediaType": task.request.media_type.value,
        "generationOutputCount": len(task.output_asset_ids),
        **(
            {
                "generationPreviewUrl": f"/api/v1/generation-assets/{task.output_asset_ids[0]}/content?projectId={context.project_id}"
            }
            if task.output_asset_ids and task.status.value == "succeeded"
            else {}
        ),
        "generationFailure": task.failure.message if task.failure else None,
    }
    if "billing.view" not in context.permissions:
        return enriched
    try:
        billing = await runtime.billing_for_task(trusted, context.project_id, task_id)
    except (GenerationRuntimeUnavailable, RuntimeError, LookupError):
        return enriched
    if billing is not None:
        enriched.update(
            {
                "generationCurrency": billing.get("currency"),
                "estimatedCostMinor": billing.get("estimated_minor"),
                "actualCostMinor": billing.get("actual_minor"),
                "billingStatus": billing.get("status"),
            }
        )
    return enriched


def _action_shot_ids(action: str, body: Mapping[str, object], payload: Mapping[str, object]) -> tuple[str, ...]:
    if action in {"batchUpdate", "runQualityCheck"}:
        return _string_list(payload.get("itemIds") or payload.get("shotIds"), code="ITEM_IDS_REQUIRED")
    if action == "reorder":
        return _string_list(payload.get("orderedShotIds"), code="ORDERED_SHOT_IDS_REQUIRED")
    if action in {"replaceShot", "splitShot", "savePrompt", "selectStoryboardCandidate", "restoreVersion"}:
        return (_required_text(body, "targetId"),)
    if action == "mergeShots":
        return _string_list(payload.get("selectedShotIds"), code="ITEM_IDS_REQUIRED")
    raise HttpContractError("UNSUPPORTED_SHOT_ACTION")


def _version_from_id(value: str) -> int:
    marker = "-v"
    if marker not in value:
        raise HttpContractError("INVALID_VERSION_ID")
    number = value.rsplit(marker, 1)[1].split("-", 1)[0]
    if not number.isdigit() or int(number) < 1:
        raise HttpContractError("INVALID_VERSION_ID")
    return int(number)


def _require_manage(context: AccessContext) -> None:
    _require_permission(context.permissions, "shot.manage")


def _require_permission(permissions: frozenset[str], permission: str) -> None:
    if permission not in permissions:
        raise PermissionDenied("PERMISSION_DENIED")


def _upload(dependencies: StoryboardHttpDependencies, context: AccessContext, upload_id: str):
    upload = dependencies.upload_store.get(context, upload_id)
    if upload is None:
        raise HttpContractError("UPLOAD_NOT_FOUND", status_code=404)
    return upload


def _batch(
    operation_id: str, item_ids: Sequence[str], request_id: str, version: int | None = None
) -> dict[str, object]:
    return {
        "operationId": operation_id,
        "items": [
            {"id": item_id, "status": "succeeded", **({"version": version} if version else {})} for item_id in item_ids
        ],
        "succeeded": len(item_ids),
        "failed": 0,
        "requestId": request_id,
    }


def _action_response(
    context: AccessContext, data: dict[str, object], *, replayed: bool = False, version: int | None = None
) -> JSONResponse:
    response = JSONResponse(
        content={
            "data": data,
            "meta": {"requestId": context.request_id, **({"collectionVersion": version} if version else {})},
        },
        headers={"X-Request-Id": context.request_id},
    )
    if replayed:
        response.headers["X-Idempotency-Replayed"] = "true"
    return response


def _action_response_for_request_id(request_id: str, data: dict[str, object]) -> JSONResponse:
    return JSONResponse(content={"data": data, "meta": {"requestId": request_id}}, headers={"X-Request-Id": request_id})


def _data_response(request_id: str, data: object, *, replayed: bool = False) -> JSONResponse:
    response = JSONResponse(
        content={"data": data, "meta": {"requestId": request_id}}, headers={"X-Request-Id": request_id}
    )
    if replayed:
        response.headers["X-Idempotency-Replayed"] = "true"
    return response


def _positive_query(request: Request, key: str) -> int:
    return _bounded_integer(
        request.query_params.get(key), default=0, minimum=1, maximum=2**31 - 1, code=f"INVALID_{key.upper()}"
    )


def _verify_generated_artifact(path: str, size_bytes: int, content_sha256: str) -> None:
    try:
        artifact = Path(path)
        if not artifact.is_file() or artifact.stat().st_size != size_bytes:
            raise HttpContractError("GENERATED_ASSET_FILE_INVALID", status_code=409)
        with artifact.open("rb") as stream:
            actual_digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if actual_digest != content_sha256:
            raise HttpContractError("GENERATED_ASSET_FILE_INVALID", status_code=409)
    except OSError as error:
        raise HttpContractError("GENERATED_ASSET_FILE_INVALID", status_code=409) from error


def _optional_bool(value: str | None) -> bool | None:
    if value is None:
        return None
    if value.casefold() == "true":
        return True
    if value.casefold() == "false":
        return False
    raise HttpContractError("INVALID_HAS_ISSUES")


def _non_negative_integer(value: str | None, *, default: int, code: str) -> int:
    parsed = _integer(value, default=default, code=code)
    if parsed < 0:
        raise HttpContractError(code)
    return parsed


def _bounded_integer(value: str | None, *, default: int, minimum: int, maximum: int, code: str) -> int:
    parsed = _integer(value, default=default, code=code)
    if not minimum <= parsed <= maximum:
        raise HttpContractError(code)
    return parsed


def _integer(value: str | None, *, default: int, code: str) -> int:
    if value is None:
        return default
    try:
        return int(value)
    except ValueError as error:
        raise HttpContractError(code) from error


def _storyboard_error_response(request: Request, error: StoryboardError) -> JSONResponse:
    if error.code in {
        "QUALITY_POLICY_REQUIRED",
        "STORYBOARD_QUALITY_POLICY_INVALID",
        "GENERATION_SUBMISSION_VERIFICATION_REQUIRED",
        "STORYBOARD_CONTINUITY_UNAVAILABLE",
    }:
        return _error_response(request, error.code, 503, {})
    if isinstance(error, PermissionDenied):
        return _error_response(request, error.code, 403, {})
    if isinstance(error, StoryboardNotFound):
        return _error_response(request, error.code, 404, {})
    if isinstance(error, (VersionConflict, IdempotencyConflict)) or error.code == "EPISODE_STORYBOARD_INPUTS_CHANGED":
        return _error_response(request, error.code, 409, error.details)
    if isinstance(error, ContractViolation):
        return _error_response(request, error.code, 400, error.details)
    return _error_response(request, error.code, 422, error.details)


def _http_exception_response(request: Request, error: HTTPException) -> JSONResponse:
    detail = error.detail
    code = detail.get("code") if isinstance(detail, Mapping) else None
    if not isinstance(code, str) or not code:
        code = {401: "UNAUTHENTICATED", 403: "FORBIDDEN", 503: "IDENTITY_CONTEXT_UNAVAILABLE"}.get(
            error.status_code, "HTTP_ERROR"
        )
    return _error_response(request, code, error.status_code, {})


def _error_response(
    request: Request,
    code: str,
    status_code: int,
    details: dict[str, object],
) -> JSONResponse:
    request_id = (request.headers.get("X-Request-Id") or "").strip() or str(uuid.uuid4())
    translated = {
        "CANDIDATE_REVIEW_NOT_FOUND": "resource_not_found",
        "DIRECTOR_CONFIRMATION_REQUIRED": "director_confirmation_required",
        "EPISODE_STORYBOARD_INPUTS_CHANGED": "episode_storyboard_inputs_changed",
        "SMART_STORYBOARD_SOURCE_CONTEXT_MISSING": "smart_storyboard_source_context_missing",
        "SMART_STORYBOARD_SOURCE_CONTEXT_MISMATCH": "smart_storyboard_source_context_mismatch",
        "SHOT_VISUAL_INPUTS_CHANGED": "shot_visual_inputs_changed",
        "STORYBOARD_CONTINUITY_INVALID": "storyboard_continuity_invalid",
        "STORYBOARD_CONTINUITY_UNAVAILABLE": "storyboard_continuity_unavailable",
    }
    message = get_translator(request)(translated[code]) if code in translated else code
    return JSONResponse(
        status_code=status_code,
        content={
            "error": {"code": code, "message": message, "retryable": status_code >= 500, "details": details},
            "meta": {"requestId": request_id},
        },
        headers={"X-Request-Id": request_id},
    )
