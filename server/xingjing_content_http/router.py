# pyright: reportMissingImports=false
from __future__ import annotations

import re
import uuid
from collections.abc import Callable, Coroutine, Mapping
from dataclasses import asdict
from typing import Any, TypedDict, cast

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import JSONResponse, Response
from fastapi.routing import APIRoute
from pydantic import TypeAdapter
from sqlalchemy.exc import SQLAlchemyError

from lib import ai_runtime
from lib.db import async_session_factory
from lib.i18n import get_locale, get_translator
from lib.text_backends.base import TextTaskType
from server.xingjing_ai.models import AiExecution
from server.xingjing_ai.service import AiConfigurationError, bind_options, record_execution
from server.xingjing_content import (
    ApplyAnalysisCommand,
    ConfirmDirectorProfileCommand,
    ContentConflict,
    ContentService,
    DirectorProfile,
    ImportScriptCommand,
    ReviseScriptCommand,
    SetDirectorProfileCommand,
)
from server.xingjing_content.ai import (
    MAX_AI_INPUT_CHARS,
    AnalyzedScript,
    ContentAiInputTooLarge,
    describe_script_trace,
)
from server.xingjing_content.ingest import extract_script_text
from server.xingjing_content.models import ContentAnalysis, ScriptDocument, ScriptVersion
from server.xingjing_content.parser import scene_heading_offsets
from server.xingjing_content.recognition import source_recognition
from server.xingjing_identity_context import TrustedWorkspaceContext

from .dependencies import ContentHttpDependencies, ContentRuntimeUnavailable

_configured_dependencies: ContentHttpDependencies | None = None
_SCRIPT_TASK_TYPES = {
    "analyze": TextTaskType.SCRIPT,
    "rewrite": TextTaskType.REWRITE,
    "generateDirector": TextTaskType.DIRECTOR,
    "suggestPassage": TextTaskType.PASSAGE,
}


class _ScriptCreativeOptions(TypedDict, total=False):
    instruction: str
    exact_dialogues: tuple[str, ...]
    approved_prompt: str


class ContentHttpError(RuntimeError):
    def __init__(self, code: str, status_code: int = 400, details: Mapping[str, object] | None = None) -> None:
        self.code = code
        self.status_code = status_code
        self.details = dict(details or {})
        super().__init__(code)


class ContentContractRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()

        async def handler(request: Request) -> Response:
            try:
                return await original(request)
            except ContentHttpError as error:
                return _error_response(request, error.code, error.status_code, error.details)
            except ContentRuntimeUnavailable as error:
                return _error_response(request, error.code, status.HTTP_503_SERVICE_UNAVAILABLE)
            except SQLAlchemyError:
                return _error_response(request, "CONTENT_RUNTIME_UNAVAILABLE", status.HTTP_503_SERVICE_UNAVAILABLE)
            except ContentConflict as error:
                return _error_response(request, str(error), status.HTTP_409_CONFLICT)
            except KeyError as error:
                code = str(error).strip("'")
                return _error_response(request, code or "SCRIPT_NOT_FOUND", status.HTTP_404_NOT_FOUND)
            except HTTPException as error:
                detail = error.detail if isinstance(error.detail, Mapping) else {}
                raw_code = detail.get("code")
                code = raw_code if isinstance(raw_code, str) else "REQUEST_REJECTED"
                return _error_response(request, code, error.status_code)
            except ContentAiInputTooLarge as error:
                return _error_response(request, str(error), status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, error.details)
            except AiConfigurationError as error:
                return _error_response(request, error.code, error.status, error.details)
            except ValueError as error:
                code = str(error) or "INVALID_REQUEST"
                if code == "CONTENT_AI_REQUEST_IN_PROGRESS":
                    return _error_response(request, code, status.HTTP_409_CONFLICT)
                if code in {"CONTENT_AI_MODEL_FAILED", "CONTENT_AI_CONFIGURATION_UNAVAILABLE"}:
                    return _error_response(
                        request,
                        code,
                        status.HTTP_502_BAD_GATEWAY,
                        {"operationStatus": "failed", "scriptChanged": False},
                    )
                if code in {"SCRIPT_FROZEN", "SCRIPT_NOT_FROZEN"}:
                    return _error_response(request, code, status.HTTP_409_CONFLICT)
                if code in {
                    "VERSION_CONFLICT",
                    "IDEMPOTENCY_KEY_REUSED",
                    "CONTENT_AI_LEGACY_RESULT_REQUIRES_NEW_OPERATION",
                }:
                    return _error_response(request, code, status.HTTP_409_CONFLICT)
                if code in {"SCRIPT_AI_STRUCTURE_INVALID", "SCRIPT_EXACT_DIALOGUE_MISSING"}:
                    return _error_response(request, code, status.HTTP_422_UNPROCESSABLE_CONTENT)
                return _error_response(request, code, status.HTTP_400_BAD_REQUEST)

        return handler


def create_content_router(dependencies: ContentHttpDependencies) -> APIRouter:
    result = APIRouter(route_class=ContentContractRoute)

    @result.get("/projects/{project_id}/content-ai-readiness")
    async def content_ai_readiness(request: Request, project_id: str):
        context = await _context(request, project_id, dependencies, "script.view")
        options = dict(request.query_params)
        task_kind = options.pop("taskKind", TextTaskType.SCRIPT)
        if task_kind not in _SCRIPT_TASK_TYPES.values():
            raise ContentHttpError("INVALID_ACTION_PAYLOAD")
        if options:
            bind_options(task_kind, {"aiOptions": options})
        readiness = await dependencies.ai_service_for(context, project_id).readiness(TextTaskType(task_kind))
        return _success(context, readiness)

    @result.get("/projects/{project_id}/script-catalog")
    async def script_catalog(request: Request, project_id: str):
        context = await _context(request, project_id, dependencies, "script.view")
        offset = _integer(request.query_params.get("offset"), default=0, minimum=0, code="INVALID_OFFSET")
        limit = _integer(request.query_params.get("limit"), default=12, minimum=1, maximum=200, code="INVALID_LIMIT")
        items, total = dependencies.service_for(context).script_catalog(
            context.workspace_id, project_id, request.query_params.get("q", ""), offset, limit
        )
        return _success(context, {"scripts": items}, total=total)

    @result.get("/projects/{project_id}/scripts")
    async def list_scripts(request: Request, project_id: str):
        context = await _context(request, project_id, dependencies, "script.view")
        service = dependencies.service_for(context)
        offset = _integer(request.query_params.get("offset"), default=0, minimum=0, code="INVALID_OFFSET")
        limit = _integer(request.query_params.get("limit"), default=50, minimum=1, maximum=200, code="INVALID_LIMIT")
        locked_raw = request.query_params.get("locked")
        if locked_raw not in {None, "true", "false"}:
            raise ContentHttpError("INVALID_LOCKED_FILTER")
        page = service.list_scripts(
            workspace_id=context.workspace_id,
            project_id=project_id,
            query=request.query_params.get("q"),
            locked=None if locked_raw is None else locked_raw == "true",
            offset=offset,
            limit=limit,
        )
        return _success(
            context, {"scripts": [_script(item, request, recognition=False) for item in page.items]}, total=page.total
        )

    @result.get("/projects/{project_id}/script-documents/{script_id}/recognition")
    async def inspect_source(request: Request, project_id: str, script_id: str):
        context = await _context(request, project_id, dependencies, "script.view")
        document = _project_script(dependencies.service_for(context), context, project_id, script_id)
        return _success(context, source_recognition(document))

    @result.get("/projects/{project_id}/scripts/{script_id}")
    @result.get("/projects/{project_id}/script-documents/{script_id}")
    async def get_script(request: Request, project_id: str, script_id: str):
        context = await _context(request, project_id, dependencies, "script.view")
        document = _project_script(dependencies.service_for(context), context, project_id, script_id)
        baseline = request.query_params.get("baselineVersion")
        candidate = request.query_params.get("candidateVersion")
        data: dict[str, object] = {"script": _script(document, request)}
        if baseline is not None or candidate is not None:
            data["comparison"] = _compare_versions(
                document,
                _integer(baseline, minimum=1, code="INVALID_BASELINE_VERSION"),
                _integer(candidate, minimum=1, code="INVALID_CANDIDATE_VERSION"),
            )
        return _success(context, data)

    @result.get("/projects/{project_id}/scripts/{script_id}/audit")
    async def get_script_audit(request: Request, project_id: str, script_id: str):
        context = await _context(request, project_id, dependencies, "script.manage")
        service = dependencies.service_for(context)
        _project_script(service, context, project_id, script_id)
        limit = _integer(request.query_params.get("limit"), default=100, minimum=1, maximum=500, code="INVALID_LIMIT")
        events = service.list_audit(
            workspace_id=context.workspace_id,
            project_id=project_id,
            script_id=script_id,
            request_id=request.query_params.get("requestId"),
            actor_id=request.query_params.get("actorId"),
            limit=limit,
        )
        return _success(context, {"events": list(events)}, total=len(events))

    @result.post("/projects/{project_id}/scripts/actions")
    async def script_actions(request: Request, project_id: str):
        body = await _json_object(request)
        action = _required_text(body, "action")
        permission = "script.view" if action == "compareVersions" else "script.manage"
        context = await _context(request, project_id, dependencies, permission)
        service = dependencies.service_for(context)
        payload = _object(body.get("payload"), "INVALID_ACTION_PAYLOAD")
        task_kind = _SCRIPT_TASK_TYPES.get(action)
        if task_kind:
            bind_options(task_kind, body)
        ai_service = dependencies.ai_service_for(context, project_id) if task_kind else None
        candidate_only = body.get("candidateOnly", True)
        if not isinstance(candidate_only, bool):
            raise ContentHttpError("INVALID_ACTION_PAYLOAD")
        if action == "compareVersions":
            document = _project_script(service, context, project_id, _required_text(body, "targetId"))
            return _success(
                context,
                {
                    "comparison": _compare_versions(
                        document, _positive(payload, "baselineVersion"), _positive(payload, "candidateVersion")
                    )
                },
            )
        if action == "prepareCreativePrompt":
            document = _project_script(service, context, project_id, _required_text(body, "targetId"))
            if document.revision != _if_match(request):
                raise ContentConflict("VERSION_CONFLICT")
            if document.locked_version_number is not None:
                raise ValueError("SCRIPT_FROZEN")
            for_action = _required_text(payload, "forAction")
            trace = describe_script_trace(
                document,
                for_action,
                _script_instruction(payload),
                _exact_dialogues(payload) if for_action == "analyze" else (),
                _literal_text(payload, "approvedPrompt") if "approvedPrompt" in payload else None,
            )
            preview_kind = _SCRIPT_TASK_TYPES[for_action]
            bind_options(preview_kind, body)
            if ai_runtime.resolve_execution is not None:
                snapshot = await ai_runtime.resolve_execution(preview_kind, project_id, preview=True)
                if snapshot:
                    trace["settings"].update(snapshot["config"])
            return _success(
                context,
                {
                    "prompt": trace["prompt"],
                    "systemPrompt": trace.get("systemPrompt"),
                    "sources": trace["sources"],
                    "trace": trace,
                },
            )
        key = request.headers.get("Idempotency-Key", "").strip()
        if not key:
            raise ContentHttpError("IDEMPOTENCY_KEY_REQUIRED")
        if action == "import":
            document = service.import_script(
                ImportScriptCommand(
                    context.workspace_id,
                    project_id,
                    _required_text(payload, "title"),
                    _required_text(payload, "filename"),
                    _required_text(payload, "mediaType"),
                    _required_text(payload, "content"),
                    key,
                )
            )
        else:
            script_id = _required_text(body, "targetId")
            _project_script(service, context, project_id, script_id)
            expected = _if_match(request)
            if action == "revise":
                document = service.revise_script(
                    ReviseScriptCommand(
                        context.workspace_id,
                        script_id,
                        expected,
                        _required_text(payload, "content"),
                        key,
                        _required_text(payload, "changeSummary"),
                    )
                )
            elif action == "replacePassage":
                document = service.replace_passage(
                    workspace_id=context.workspace_id,
                    script_id=script_id,
                    expected_revision=expected,
                    idempotency_key=key,
                    original=_literal_text(payload, "originalText"),
                    replacement=_literal_text(payload, "replacementText", allow_empty=True),
                    paragraph_id=_literal_text(payload, "paragraphId") if "paragraphId" in payload else None,
                )
            elif action == "adoptAiCandidate":
                async with async_session_factory() as session:
                    execution = await session.get(AiExecution, _required_text(payload, "executionId"))
                if (
                    execution is None
                    or execution.workspace_id != context.workspace_id
                    or execution.project_id != project_id
                    or not execution.candidate
                    or execution.candidate.get("scriptId") != script_id
                ):
                    raise ContentHttpError("AI_EXECUTION_NOT_FOUND", 404)
                candidate = execution.candidate
                if expected != candidate["revision"]:
                    raise ContentHttpError("VERSION_CONFLICT", 409)
                adoption_key = f"ai-adopt:{execution.id}"
                if candidate["action"] == "analyze":
                    document = service.apply_analysis(
                        ApplyAnalysisCommand(
                            context.workspace_id,
                            script_id,
                            expected,
                            adoption_key,
                            TypeAdapter(ContentAnalysis).validate_python(candidate["analysis"]),
                            candidate["content"],
                        )
                    )
                elif candidate["action"] == "rewrite":
                    document = service.revise_script(
                        ReviseScriptCommand(
                            context.workspace_id,
                            script_id,
                            expected,
                            candidate["content"],
                            adoption_key,
                            candidate["summary"],
                        )
                    )
                else:
                    raise ContentHttpError("INVALID_ACTION_PAYLOAD")
                await record_execution(execution.snapshot, status="adopted")
            elif action in {"setDirectorProfile", "confirmProduction"}:
                command = SetDirectorProfileCommand(
                    context.workspace_id, script_id, expected, key, _profile(payload), actor_id=context.actor_id
                )
                if action == "confirmProduction":
                    document = service.confirm_production_script(command)
                else:
                    document = service.set_director_profile(command)
            elif action == "confirmDirectorProfile":
                note = payload.get("note", "")
                if not isinstance(note, str):
                    raise ContentHttpError("INVALID_DIRECTOR_PROFILE")
                document = service.confirm_director_profile(
                    ConfirmDirectorProfileCommand(
                        context.workspace_id,
                        script_id,
                        expected,
                        key,
                        _required_text(payload, "candidateId"),
                        context.actor_id,
                        note,
                    )
                )
            elif action == "freeze":
                document = service.freeze_script(
                    workspace_id=context.workspace_id,
                    script_id=script_id,
                    expected_revision=expected,
                    idempotency_key=key,
                )
            elif action == "restoreVersion":
                document = service.restore_script_version(
                    workspace_id=context.workspace_id,
                    script_id=script_id,
                    source_version_number=_positive(payload, "sourceVersion"),
                    expected_revision=expected,
                    idempotency_key=key,
                    reason=_required_text(payload, "reason"),
                )
            elif action == "analyze":
                assert ai_service is not None
                creative_options: _ScriptCreativeOptions = {}
                if "instruction" in payload:
                    creative_options["instruction"] = _script_instruction(payload)
                if "exactDialogues" in payload:
                    creative_options["exact_dialogues"] = _exact_dialogues(payload)
                if "approvedPrompt" in payload:
                    creative_options["approved_prompt"] = _literal_text(payload, "approvedPrompt")
                analyzed = await ai_service.analyze(
                    _project_script(service, context, project_id, script_id),
                    expected_revision=expected,
                    idempotency_key=key,
                    **creative_options,
                )
                snapshot = getattr(ai_service, "ai_execution", None)
                if candidate_only and snapshot and isinstance(analyzed, AnalyzedScript):
                    await record_execution(
                        snapshot,
                        candidate={
                            "action": action,
                            "scriptId": script_id,
                            "revision": expected,
                            "content": analyzed.content,
                            "analysis": asdict(analyzed.analysis),
                            "original": _project_script(
                                service, context, project_id, script_id
                            ).current_version.source_content,
                        },
                    )
                    return _success(
                        context,
                        {
                            "script": _script(_project_script(service, context, project_id, script_id), request),
                            "aiExecution": snapshot,
                            "candidateReady": True,
                        },
                    )
                document = service.apply_analysis(
                    ApplyAnalysisCommand(
                        context.workspace_id,
                        script_id,
                        expected,
                        key,
                        analyzed.analysis if isinstance(analyzed, AnalyzedScript) else analyzed,
                        analyzed.content if isinstance(analyzed, AnalyzedScript) else None,
                    )
                )
            elif action == "generateDirector":
                assert ai_service is not None
                profile = await ai_service.direct(
                    _project_script(service, context, project_id, script_id),
                    expected_revision=expected,
                    idempotency_key=key,
                )
                document = service.set_director_profile(
                    SetDirectorProfileCommand(
                        context.workspace_id, script_id, expected, key, profile, origin="ai", actor_id=context.actor_id
                    )
                )
            elif action == "suggestPassage":
                assert ai_service is not None
                suggestion = await ai_service.suggest_passage(
                    _project_script(service, context, project_id, script_id),
                    expected_revision=expected,
                    paragraph_id=_required_text(payload, "paragraphId"),
                    idempotency_key=key,
                    locale=get_locale(request),
                )
                return _success(
                    context, {"suggestion": suggestion, "aiExecution": getattr(ai_service, "ai_execution", None)}
                )
            elif action == "rewrite":
                assert ai_service is not None
                content, summary = await ai_service.rewrite(
                    _project_script(service, context, project_id, script_id),
                    expected_revision=expected,
                    instruction=_required_text(payload, "instruction"),
                    idempotency_key=key,
                    **(
                        {"approved_prompt": _literal_text(payload, "approvedPrompt")}
                        if "approvedPrompt" in payload
                        else {}
                    ),
                )
                snapshot = getattr(ai_service, "ai_execution", None)
                if candidate_only and snapshot:
                    await record_execution(
                        snapshot,
                        candidate={
                            "action": action,
                            "scriptId": script_id,
                            "revision": expected,
                            "content": content,
                            "summary": summary,
                            "original": _project_script(
                                service, context, project_id, script_id
                            ).current_version.source_content,
                        },
                    )
                    return _success(
                        context,
                        {
                            "script": _script(_project_script(service, context, project_id, script_id), request),
                            "aiExecution": snapshot,
                            "candidateReady": True,
                        },
                    )
                document = service.revise_script(
                    ReviseScriptCommand(
                        context.workspace_id,
                        script_id,
                        expected,
                        content,
                        key,
                        summary,
                    )
                )
            else:
                raise ContentHttpError("UNSUPPORTED_SCRIPT_ACTION")
        return _success(
            context,
            {
                "script": _script(document, request),
                **({"aiExecution": getattr(ai_service, "ai_execution", None)} if ai_service else {}),
            },
        )

    @result.post("/projects/{project_id}/scripts/imports")
    async def import_script_file(
        request: Request,
        project_id: str,
        title: str = Form(...),
        file: UploadFile = File(...),
    ):
        context = await _context(request, project_id, dependencies, "script.manage")
        key = request.headers.get("Idempotency-Key", "").strip()
        if not key:
            raise ContentHttpError("IDEMPOTENCY_KEY_REQUIRED")
        filename = (file.filename or "").strip()
        if not filename:
            raise ContentHttpError("FILENAME_REQUIRED")
        raw = await file.read(20 * 1024 * 1024 + 1)
        content, media_type = extract_script_text(filename, raw)
        document = dependencies.service_for(context).import_script(
            ImportScriptCommand(
                context.workspace_id,
                project_id,
                title.strip() or filename.rsplit(".", 1)[0],
                filename,
                media_type,
                content,
                key,
            )
        )
        return _success(context, {"script": _script(document, request)})

    return result


class _ConfiguredDependencies:
    def __getattr__(self, name: str) -> object:
        if _configured_dependencies is None:
            raise ContentHttpError("CONTENT_HTTP_DEPENDENCIES_UNAVAILABLE", status.HTTP_503_SERVICE_UNAVAILABLE)
        return getattr(_configured_dependencies, name)


def configure_content_http(dependencies: ContentHttpDependencies) -> APIRouter:
    global _configured_dependencies
    _configured_dependencies = dependencies
    return router


router = create_content_router(cast(ContentHttpDependencies, _ConfiguredDependencies()))


async def _context(
    request: Request, project_id: str, dependencies: ContentHttpDependencies, permission: str
) -> TrustedWorkspaceContext:
    if dependencies.unavailable_code is not None:
        raise ContentRuntimeUnavailable(dependencies.unavailable_code)
    context = await dependencies.trusted_context_resolver(request)
    if permission not in context.permissions:
        raise ContentHttpError("PERMISSION_DENIED", status.HTTP_403_FORBIDDEN, {"permission": permission})
    if not await dependencies.project_scope_authorizer(context, project_id):
        raise ContentHttpError("PROJECT_NOT_FOUND", status.HTTP_404_NOT_FOUND)
    return context


def _project_script(
    service: ContentService, context: TrustedWorkspaceContext, project_id: str, script_id: str
) -> ScriptDocument:
    document = service.get_script(workspace_id=context.workspace_id, script_id=script_id)
    if document.project_id != project_id:
        raise ContentHttpError("SCRIPT_NOT_FOUND", status.HTTP_404_NOT_FOUND)
    return document


async def _json_object(request: Request) -> Mapping[str, object]:
    try:
        return _object(await request.json(), "INVALID_REQUEST_BODY")
    except ValueError as error:
        raise ContentHttpError("INVALID_JSON") from error


def _object(value: object, code: str) -> Mapping[str, object]:
    if not isinstance(value, Mapping):
        raise ContentHttpError(code)
    return cast(Mapping[str, object], value)


def _required_text(value: Mapping[str, object], key: str) -> str:
    item = value.get(key)
    if not isinstance(item, str) or not item.strip():
        raise ContentHttpError(f"{key.upper()}_REQUIRED")
    return item.strip()


def _literal_text(value: Mapping[str, object], key: str, *, allow_empty: bool = False) -> str:
    item = value.get(key)
    if not isinstance(item, str) or (not allow_empty and not item.strip()):
        raise ContentHttpError("INVALID_ACTION_PAYLOAD")
    return item


def _script_instruction(value: Mapping[str, object]) -> str:
    return _literal_text(value, "instruction", allow_empty=True) if "instruction" in value else ""


def _exact_dialogues(value: Mapping[str, object]) -> tuple[str, ...]:
    items = value.get("exactDialogues", [])
    if (
        not isinstance(items, list)
        or len(items) > 20
        or any(
            not isinstance(item, str) or not item.strip() or len(item) > 1000 or "\n" in item or "\r" in item
            for item in items
        )
    ):
        raise ContentHttpError("INVALID_ACTION_PAYLOAD")
    return tuple(_spoken_words(item) for item in items)


def _spoken_words(value: str) -> str:
    # A pasted novel sentence can include a speech tag outside the quoted line.
    quoted = re.fullmatch(r'[^“”"]*(?:“([^“”]+)”|"([^"]+)")\s*', value)
    if quoted is None:
        return value
    return quoted.group(1) if quoted.group(1) is not None else quoted.group(2)


def _integer(
    value: str | None, *, default: int | None = None, minimum: int, maximum: int = 2**31 - 1, code: str
) -> int:
    if value is None and default is not None:
        return default
    if value is None or not value.isdigit():
        raise ContentHttpError(code)
    parsed = int(value)
    if not minimum <= parsed <= maximum:
        raise ContentHttpError(code)
    return parsed


def _positive(payload: Mapping[str, object], key: str) -> int:
    value = payload.get(key)
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise ContentHttpError(f"{key.upper()}_REQUIRED")
    return value


def _if_match(request: Request) -> int:
    raw = request.headers.get("If-Match", "").strip().strip('"')
    return _integer(raw, minimum=1, code="EXPECTED_VERSION_REQUIRED")


def _profile(payload: Mapping[str, object]) -> DirectorProfile:
    profile = _object(payload.get("profile", payload), "INVALID_DIRECTOR_PROFILE")
    allowed = {"audience", "pacing", "visualStyle", "cameraLanguage", "productionConstraints"}
    unexpected = set(profile) - allowed
    if unexpected:
        raise ContentHttpError("INVALID_DIRECTOR_PROFILE", details={"fields": sorted(unexpected)})
    constraints = profile.get("productionConstraints", [])
    if not isinstance(constraints, list) or any(not isinstance(item, str) for item in constraints):
        raise ContentHttpError("INVALID_DIRECTOR_PROFILE")
    values = {key: profile.get(key) for key in ("audience", "pacing", "visualStyle", "cameraLanguage")}
    if any(value is not None and not isinstance(value, str) for value in values.values()):
        raise ContentHttpError("INVALID_DIRECTOR_PROFILE")
    return DirectorProfile(
        audience=cast(str | None, values["audience"]),
        pacing=cast(str | None, values["pacing"]),
        visual_style=cast(str | None, values["visualStyle"]),
        camera_language=cast(str | None, values["cameraLanguage"]),
        production_constraints=tuple(cast(str, item) for item in constraints),
    )


def _script(document: ScriptDocument, request: Request, *, recognition: bool = True) -> dict[str, object]:
    return {
        "id": document.script_id,
        "projectId": document.project_id,
        "title": document.title,
        "revision": document.revision,
        "sourceDocument": asdict(document.source_document),
        **({"recognition": source_recognition(document)} if recognition else {}),
        **({"recoveryOrigin": asdict(document.recovery_origin)} if document.recovery_origin else {}),
        "versions": [_version_payload(item, document, request) for item in document.versions],
        "aiInputLimitCharacters": MAX_AI_INPUT_CHARS,
        "lockedVersionNumber": document.locked_version_number,
        "directorState": document.director_state,
        "currentDirectorConfirmationId": document.confirmed_director.id if document.confirmed_director else None,
        "directorCandidates": [
            {
                "id": candidate.id,
                "number": candidate.number,
                "scriptVersionId": candidate.script_version_id,
                "scriptContentDigest": candidate.script_content_digest,
                "profile": _profile_projection(candidate.profile),
                "origin": candidate.origin,
                "createdBy": candidate.created_by,
                "createdAt": candidate.created_at,
            }
            for candidate in document.director_versions
        ],
        "directorConfirmations": [
            {
                "id": confirmation.id,
                "candidateId": confirmation.candidate_id,
                "candidateNumber": confirmation.candidate_number,
                "scriptVersionId": confirmation.script_version_id,
                "scriptContentDigest": confirmation.script_content_digest,
                "profileDigest": confirmation.profile_digest,
                "confirmedBy": confirmation.confirmed_by,
                "confirmedAt": confirmation.confirmed_at,
                "note": confirmation.note,
            }
            for confirmation in document.director_confirmations
        ],
        "directorProfile": {
            "audience": document.director_profile.audience,
            "pacing": document.director_profile.pacing,
            "visualStyle": document.director_profile.visual_style,
            "cameraLanguage": document.director_profile.camera_language,
            "productionConstraints": list(document.director_profile.production_constraints),
        },
    }


def _profile_projection(profile: DirectorProfile) -> dict[str, object]:
    return {
        "audience": profile.audience,
        "pacing": profile.pacing,
        "visualStyle": profile.visual_style,
        "cameraLanguage": profile.camera_language,
        "productionConstraints": list(profile.production_constraints),
    }


def _version_payload(version: ScriptVersion, document: ScriptDocument, request: Request) -> dict[str, object]:
    analysis = version.analysis
    heading_offsets = scene_heading_offsets(version.source_content)
    mappings = document.mapping_projection(version)
    issue_keys = {
        "SCRIPT_PREFIX_CONTENT_UNPARSED": "script_prefix_content_unparsed",
        "PARAGRAPH_TEXT_REQUIRED": "script_paragraph_text_required",
    }
    return {
        "number": version.number,
        "sourceContent": version.source_content,
        **(
            {"sourceAttributions": [asdict(item) for item in version.source_attributions]}
            if version.source_attributions
            else {}
        ),
        "scenes": [
            {
                "sceneId": scene.scene_id,
                "headingStart": heading_offsets[index] if len(heading_offsets) == len(version.scenes) else None,
                "heading": {
                    "location": scene.heading.location,
                    "timeOfDay": scene.heading.time_of_day,
                    "setting": scene.heading.setting,
                },
                "paragraphs": [
                    {
                        "paragraphId": paragraph.paragraph_id,
                        "kind": paragraph.kind,
                        "text": paragraph.text,
                        "sourceText": paragraph.source_text,
                        "speaker": paragraph.speaker,
                    }
                    for paragraph in scene.paragraphs
                ],
            }
            for index, scene in enumerate(version.scenes)
        ],
        "scriptMappings": [
            {
                "targetId": mapping.target_id,
                "sourceStart": mapping.source_start,
                "sourceEnd": mapping.source_end,
            }
            for mapping in version.source_mappings
        ],
        "sourceMappings": [
            {
                "targetId": mapping["target_id"],
                "sourceStart": mapping["source_start"],
                "sourceEnd": mapping["source_end"],
            }
            for mapping in mappings["source_mappings"]
        ],
        "sourceMappingCoordinateSystem": mappings["source_mapping_coordinate_system"],
        "scriptMappingCoordinateSystem": "script_version",
        "unmappedParagraphIds": mappings["unmapped_paragraph_ids"],
        "sourcePreamble": version.source_preamble,
        "validationErrors": [
            {
                "code": issue.code,
                "field": issue.path,
                "message": get_translator(request)(issue_keys[issue.code])
                if issue.code in issue_keys
                else issue.message,
                "severity": issue.severity,
            }
            for issue in version.validation_errors
        ],
        "changeSummary": version.change_summary,
        "analysis": {
            "wordCount": analysis.word_count,
            "characterCount": analysis.character_count,
            "sceneCount": analysis.scene_count,
            "dialogueCount": analysis.dialogue_count,
            "estimatedDurationMs": analysis.estimated_duration_ms,
            "estimatedEpisodeCount": analysis.estimated_episode_count,
            "sensitiveTerms": list(analysis.sensitive_terms),
            "characters": [asdict(item) for item in analysis.characters],
            "locations": list(analysis.locations),
            "props": list(analysis.props),
            "relationships": [asdict(item) for item in analysis.relationships],
            "storyBeats": [
                {"label": item.label, "summary": item.summary, "sceneIds": list(item.scene_ids)}
                for item in analysis.story_beats
            ],
            "episodeSuggestions": list(analysis.episode_suggestions),
        },
    }


def _compare_versions(document: ScriptDocument, baseline_number: int, candidate_number: int) -> dict[str, object]:
    baseline = _version(document, baseline_number)
    candidate = _version(document, candidate_number)
    changed = [
        name
        for name in (
            "sourceContent",
            "scenes",
            "sourceMappings",
            "sourceAttributions",
            "validationErrors",
            "changeSummary",
            "analysis",
        )
        if _version_value(baseline, name, document) != _version_value(candidate, name, document)
    ]
    return {"baselineVersion": baseline_number, "candidateVersion": candidate_number, "changedFields": changed}


def _version(document: ScriptDocument, number: int) -> ScriptVersion:
    result = next((item for item in document.versions if item.number == number), None)
    if result is None:
        raise ContentHttpError("VERSION_NOT_FOUND", status.HTTP_404_NOT_FOUND)
    return result


def _version_value(version: ScriptVersion, name: str, document: ScriptDocument) -> object:
    values = {
        "sourceContent": version.source_content,
        "scenes": version.scenes,
        "sourceMappings": document.mapping_projection(version)["source_mappings"],
        "sourceAttributions": version.source_attributions,
        "validationErrors": version.validation_errors,
        "changeSummary": version.change_summary,
        "analysis": version.analysis,
    }
    return values[name]


def _success(context: TrustedWorkspaceContext, data: Mapping[str, object], *, total: int | None = None) -> JSONResponse:
    meta: dict[str, object] = {"requestId": context.request_id}
    if total is not None:
        meta["total"] = total
    return JSONResponse({"data": data, "meta": meta}, headers={"X-Request-Id": context.request_id})


def _error_response(
    request: Request, code: str, status_code: int, details: Mapping[str, object] | None = None
) -> JSONResponse:
    request_id = (request.headers.get("X-Request-Id") or str(uuid.uuid4())).strip()
    return JSONResponse(
        {
            "error": {
                "code": code,
                "message": _error_message(code, request),
                "retryable": status_code >= 500 or code == "CONTENT_AI_REQUEST_IN_PROGRESS",
                "details": dict(details or {}),
            },
            "meta": {"requestId": request_id},
        },
        status_code=status_code,
        headers={"X-Request-Id": request_id},
    )


def _error_message(code: str, request: Request) -> str:
    translated = {
        "SCRIPT_SOURCE_IS_PATH": "script_source_is_path",
        "DIRECTOR_CANDIDATE_NOT_FOUND": "director_candidate_not_found",
        "DIRECTOR_CANDIDATE_STALE": "director_candidate_stale",
        "DIRECTOR_PROFILE_INCOMPLETE": "director_profile_incomplete",
        "DIRECTOR_CONFIRMATION_REQUIRED": "director_confirmation_required",
        "INVALID_DIRECTOR_PROFILE": "director_profile_invalid",
        "CONTENT_AI_CONFIGURATION_UNAVAILABLE": "content_ai_configuration_unavailable",
        "CONTENT_AI_MODEL_FAILED": "content_ai_model_failed",
        "CONTENT_AI_INPUT_TOO_LARGE": "content_ai_input_too_large",
        "CONTENT_AI_LEGACY_RESULT_REQUIRES_NEW_OPERATION": "content_ai_legacy_result_requires_new_operation",
        "SCRIPT_AI_STRUCTURE_INVALID": "script_ai_structure_invalid",
        "SCRIPT_PREFIX_CONTENT_UNPARSED": "script_prefix_content_unparsed",
        "PARAGRAPH_TEXT_REQUIRED": "script_paragraph_text_required",
    }
    if code in translated:
        return get_translator(request)(translated[code])
    messages = {
        "CONTENT_AI_REQUEST_IN_PROGRESS": "相同操作正在处理中，请稍后刷新。",
        "SCRIPT_FROZEN": "剧本已冻结，不能再修改正文或结构。",
        "SCRIPT_NOT_FROZEN": "请先冻结当前剧本版本，再生成导演方案。",
        "VERSION_CONFLICT": "剧本已被其他操作更新，请刷新后重新提交。",
        "PERMISSION_DENIED": "当前账号没有执行此操作的权限。",
        "SCRIPT_FILE_TYPE_UNSUPPORTED": "仅支持 TXT、Markdown 和 DOCX 文件。",
        "SCRIPT_FILE_TOO_LARGE": "剧本文件超过 20MB 上限。",
        "DOCX_INVALID": "DOCX 文件损坏或格式不受支持。",
    }
    return messages.get(code, code)
