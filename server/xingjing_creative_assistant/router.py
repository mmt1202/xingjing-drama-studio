from __future__ import annotations

import asyncio
import json
import logging
import os
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable
from functools import wraps
from typing import Annotated, Any, ClassVar

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.routing import APIRoute
from sqlalchemy.exc import SQLAlchemyError
from starlette.datastructures import FormData, UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from lib.ai_runtime import options_for
from lib.episode_ledger import ordered_episode_entries
from lib.i18n import get_locale
from lib.project_manager import get_project_manager
from server.xingjing_ai.service import AiConfigurationError, digest, object_options, validate_options
from server.xingjing_generation_runtime.artifact_storage import (
    GeneratedArtifactStorageError,
    LocalGenerationArtifactStore,
)
from server.xingjing_generation_runtime.runtime import GenerationRuntime, GenerationRuntimeUnavailable
from server.xingjing_identity_context import TrustedWorkspaceContext
from server.xingjing_storyboard.errors import (
    FrozenStoryboardViolation,
    IdempotencyConflict,
    PermissionDenied,
    StoryboardError,
    StoryboardNotFound,
    VersionConflict,
)
from server.xingjing_storyboard.reference_clips import ApplyReferenceSegments, ReferenceClip
from server.xingjing_storyboard.service import ShotDraft
from server.xingjing_storyboard_runtime.runtime import StoryboardRuntime

from . import conversation, turn_stream
from .canvas_actions import canvas_target, run_canvas_action, selected_chat_image
from .dialogue import (
    CreativeUpdateSink,
    approval_message,
    approved_reply,
    brief_action,
    draft_reply,
    exact_reply,
    reply_task,
    target_signature,
)
from .models import ApplyShotInput, TurnInput
from .references import (
    MAX_UPLOAD_BYTES,
    CreativeReference,
    get_reference,
    reference_cuts,
    reference_video_info,
    resolve_verified_file,
    store_reference,
)
from .types import CreativeError, CreativeTopic

logger = logging.getLogger(__name__)

_SCOPE_PERMISSION = {"script": "script", "character": "asset", "shot": "shot", "audio": "audio"}
_MAX_FORM_BYTES = MAX_UPLOAD_BYTES + 64 * 1024


class _UploadTooLarge(MultiPartException):
    pass


class _CreativeRoute(APIRoute):
    error_codes: ClassVar[dict[type[Exception], tuple[str, int]]] = {
        GenerationRuntimeUnavailable: ("CREATIVE_SERVICE_UNAVAILABLE", 503),
        SQLAlchemyError: ("CREATIVE_SERVICE_UNAVAILABLE", 503),
        GeneratedArtifactStorageError: ("CREATIVE_REFERENCE_UNAVAILABLE", 503),
        PermissionError: ("PERMISSION_DENIED", 403),
        OSError: ("CREATIVE_REFERENCE_UNAVAILABLE", 503),
        LookupError: ("PROJECT_NOT_FOUND", 404),
    }

    def get_route_handler(self) -> Callable:
        original = super().get_route_handler()

        @wraps(original)
        async def mapped(request: Request) -> Response:
            try:
                return await original(request)
            except CreativeError as error:
                code, status = error.code, error.status
            except HTTPException as error:
                detail: Any = error.detail
                if not isinstance(detail, dict) or not isinstance(detail.get("code"), str):
                    raise
                code, status = detail["code"], error.status_code
            except tuple(self.error_codes) as error:
                code, status = next(value for kind, value in self.error_codes.items() if isinstance(error, kind))
                if status == 503:
                    logger.warning("Creative assistant dependency unavailable (%s)", type(error).__name__)
            return JSONResponse(status_code=status, content={"error": {"code": code}})

        return mapped


async def _checked_context(
    generation: GenerationRuntime, request: Request, project_id: str, topic: CreativeTopic, *, manage: bool
) -> TrustedWorkspaceContext:
    permission = f"{_SCOPE_PERMISSION[topic]}.{'manage' if manage else 'view'}"
    trusted = await generation.context_for(request, project_id, permission)
    expected_workspace = request.headers.get("X-Workspace-Id")
    if expected_workspace and expected_workspace != trusted.workspace_id:
        raise CreativeError("CREATIVE_SCOPE_CHANGED", 409)
    return trusted


def _conversation_id(trusted: TrustedWorkspaceContext, project_id: str, topic: str, scope_key: str) -> str:
    if not scope_key.strip():
        raise CreativeError("CREATIVE_INPUT_INVALID")
    return conversation.scope_id(
        trusted.tenant_id, trusted.workspace_id, project_id, trusted.actor_id, topic, scope_key
    )


def _validate_turn(turn: TurnInput) -> None:
    brief_action(turn)
    canvas_target(turn)
    if turn.action and turn.topic != "shot":
        raise CreativeError("CREATIVE_INPUT_INVALID")
    try:
        context_length = len(json.dumps(turn.context, ensure_ascii=False, allow_nan=False))
    except (ValueError, RecursionError) as error:
        raise CreativeError("CREATIVE_INPUT_INVALID") from error
    title = turn.context.get("title")
    if not turn.message.strip() or not isinstance(title, str) or not title.strip():
        raise CreativeError("CREATIVE_INPUT_INVALID")
    if context_length > 64_000:
        raise CreativeError("CREATIVE_CONTEXT_TOO_LARGE", 413)
    ids = turn.referenceIds
    if len(set(ids)) != len(ids) or any(not ref.startswith("creative-ref-") or len(ref) != 45 for ref in ids):
        raise CreativeError("CREATIVE_INPUT_INVALID")
    try:
        options = turn.aiOptions if turn.aiOptions is not None else options_for(str(reply_task(turn)))
        turn.aiOptions = validate_options(options)
    except AiConfigurationError as error:
        raise CreativeError(error.code, error.status) from error


async def _reference(
    trusted: TrustedWorkspaceContext, project_id: str, topic: str, reference_id: str
) -> CreativeReference:
    result = await get_reference(trusted.workspace_id, project_id, trusted.actor_id, reference_id)
    if result is None or result.topic != topic:
        raise CreativeError("CREATIVE_REFERENCE_UNAVAILABLE", 404)
    return result


async def _reference_list(
    trusted: TrustedWorkspaceContext, project_id: str, topic: str, ids: list[str]
) -> list[CreativeReference]:
    return [await _reference(trusted, project_id, topic, ref) for ref in ids]


async def _form_data(request: Request) -> FormData:
    content_size = request.headers.get("content-length", "")
    if content_size.isdecimal() and int(content_size) > _MAX_FORM_BYTES:
        raise CreativeError("CREATIVE_REFERENCE_TOO_LARGE", 413)

    async def limited_stream() -> AsyncGenerator[bytes, None]:
        size = 0
        async for block in request.stream():
            size += len(block)
            if size > _MAX_FORM_BYTES:
                raise _UploadTooLarge("Reference exceeds the upload limit")
            yield block

    try:
        return await MultiPartParser(request.headers, limited_stream(), max_files=1, max_fields=1).parse()
    except _UploadTooLarge as error:
        raise CreativeError("CREATIVE_REFERENCE_TOO_LARGE", 413) from error
    except MultiPartException as error:
        raise CreativeError("CREATIVE_INPUT_INVALID") from error


async def _file_blocks(file: UploadFile) -> AsyncIterator[bytes]:
    while block := await file.read(1024 * 1024):
        yield block


def create_creative_router(generation: GenerationRuntime, storyboard: StoryboardRuntime | None = None) -> APIRouter:
    router = APIRouter(prefix="/projects/{project_id}/creative-assistant", route_class=_CreativeRoute)
    root = os.environ.get("XINGJING_M06_ARTIFACT_ROOT", "").strip()
    store = LocalGenerationArtifactStore(root) if root else None

    def available_store() -> LocalGenerationArtifactStore:
        if store is None:
            raise CreativeError("CREATIVE_REFERENCE_UNAVAILABLE", 503)
        return store

    @router.get("/conversation")
    async def read(
        request: Request,
        project_id: str,
        scopeKey: Annotated[str, Query(min_length=1, max_length=192)],
        topic: CreativeTopic,
    ) -> dict[str, Any]:
        trusted = await _checked_context(generation, request, project_id, topic, manage=False)
        scope = _conversation_id(trusted, project_id, topic, scopeKey)
        data = await conversation.read_conversation(scope)
        active = await turn_stream.latest_turn(scope, data["revision"])
        return {
            "data": {**data, "turn": active, "canReply": f"{_SCOPE_PERMISSION[topic]}.manage" in trusted.permissions}
        }

    async def prepare_turn(
        request: Request, project_id: str, turn: TurnInput
    ) -> tuple[str, list[CreativeReference], dict]:
        trusted = await _checked_context(generation, request, project_id, turn.topic, manage=True)
        _validate_turn(turn)
        scope = _conversation_id(trusted, project_id, turn.topic, turn.scopeKey)
        target = json.dumps(
            [turn.action or "creative-chat", turn.topic, turn.scopeKey], ensure_ascii=False, separators=(",", ":")
        )
        saved = await object_options(trusted.workspace_id, project_id, trusted.actor_id, str(reply_task(turn)), target)
        references = await _reference_list(trusted, project_id, turn.topic, turn.referenceIds)
        return scope, references, saved

    async def finish_reply(
        request: Request,
        project_id: str,
        turn: TurnInput,
        scope: str,
        references: list[CreativeReference],
        saved_options: dict,
        on_delta: Callable[[str], Awaitable[None]] | None = None,
        on_update: CreativeUpdateSink | None = None,
    ) -> dict[str, Any]:
        claim = await conversation.claim_turn(scope, turn)
        if claim.token is None:
            data = conversation.conversation_view(claim.revision, claim.exchanges)
            if claim.exchanges[-1]["user"]["id"] != turn.clientTurnId and data.get("proposal"):
                data["proposal"] = {**data["proposal"], "intent": "propose"}
            return {"data": data}
        lease = asyncio.create_task(conversation.keep_claim(scope, claim))
        try:
            locale = get_locale(request)
            public_steps: list[dict[str, object]] = []

            def record_update(name: str, data: dict[str, object]) -> None:
                if name == "activity":
                    if public_steps and data.get("stage") == public_steps[-1].get("stage") == "planning":
                        public_steps[-1] = data
                    elif not public_steps or public_steps[-1] != data:
                        public_steps.append(data)
                if on_update:
                    on_update(name, data)

            board_id = turn.context.get("storyboardId")
            shot_source = turn.context.get("shotSource")
            if turn.topic == "shot" and (board_id or shot_source is not None):
                if storyboard is None:
                    raise CreativeError("CREATIVE_SERVICE_UNAVAILABLE", 503)
                if board_id:
                    target, version = turn.context.get("targetId"), turn.context.get("boardVersion")
                elif isinstance(shot_source, dict):
                    board_id, target, version = (
                        shot_source.get("board"),
                        shot_source.get("shot"),
                        shot_source.get("version"),
                    )
                else:
                    raise CreativeError("CREATIVE_INPUT_INVALID")
                if not isinstance(board_id, str) or not isinstance(target, str) or type(version) is not int:
                    raise CreativeError("CREATIVE_INPUT_INVALID")
                access = await storyboard.access_context(request, project_id=project_id)
                try:
                    verified = await asyncio.to_thread(
                        storyboard.shot_writing_context, access, board_id, target, version
                    )
                except StoryboardError as error:
                    if error.code.endswith("_UNAVAILABLE"):
                        raise CreativeError("CREATIVE_SERVICE_UNAVAILABLE", 503) from error
                    raise CreativeError("CREATIVE_REVISION_CHANGED", 409) from error
                if turn.context.get("storyboardId"):
                    turn.context.update(verified)
                else:
                    # A canvas card borrows shot context but keeps its own editable prompt and apply target.
                    turn.context["shotContext"] = verified
            canvas = canvas_target(turn)

            async def read_selected_image():
                if canvas is None:
                    return None
                trusted = await _checked_context(generation, request, project_id, turn.topic, manage=True)
                return await selected_chat_image(generation, trusted, project_id, canvas, claim.exchanges)

            exact = None
            if not brief_action(turn):
                proposal = approved_reply(turn, claim.exchanges, references)
                exact = (
                    (approval_message(locale), proposal)
                    if proposal is not None
                    else exact_reply(turn, locale, references)
                )
            if exact is not None:
                reply_text, proposal = exact
                model_input: dict[str, Any] = {"kind": "local"}
            else:
                turn.aiOptions = {**saved_options, **(turn.aiOptions or {})}
                record_update("activity", {"stage": "context", "detail": turn.context.get("title", "")})
                source = turn.context.get("sourceText")
                if isinstance(source, str) and source.strip():
                    record_update("activity", {"stage": "excerpt", "detail": source.strip()[:160]})
                elif isinstance(description := turn.context.get("prompt"), str) and description.strip():
                    record_update("activity", {"stage": "description", "detail": description.strip()[:160]})
                reply_text, proposal, trace = await draft_reply(
                    turn,
                    project_id,
                    locale,
                    claim.exchanges,
                    references,
                    store,
                    request_key=f"creative:{scope}:{turn.clientTurnId}",
                    on_delta=on_delta,
                    on_update=record_update,
                    read_selected_image=read_selected_image if canvas and canvas.media == "image" else None,
                )
                model_input = dict(trace)
            approach = proposal.pop("approach", None)
            run = None
            if (
                canvas
                and turn.context.get("briefMode") != "optimize"
                and proposal.get("intent") == "confirm"
                and proposal.get("action") == canvas.action
                and proposal.get("prompt", "").strip()
            ):
                context = await _checked_context(generation, request, project_id, turn.topic, manage=True)
                run = await run_canvas_action(
                    generation,
                    context,
                    project_id,
                    canvas,
                    proposal["prompt"],
                    turn,
                    scope,
                    claim.exchanges,
                    from_original=proposal.get("sourceBase") == "original",
                    output_ratio=proposal.get("outputRatio"),
                )
            card_basis = turn.context.get("cardBasis")
            if turn.context.get("cardBrief") and isinstance(card_basis, str) and len(card_basis) == 64:
                proposal["cardBasis"] = card_basis
            exchange = {
                "fingerprint": claim.fingerprint,
                "target": turn.context.get("title"),
                "targetInput": target_signature(turn),
                **(
                    {
                        "shotTarget": {
                            "board": turn.context["storyboardId"],
                            "shot": turn.context["targetId"],
                            "version": turn.context["boardVersion"],
                        }
                    }
                    if turn.topic == "shot" and turn.context.get("storyboardId")
                    else {}
                ),
                "referenceIds": turn.referenceIds,
                "user": {
                    "id": turn.clientTurnId,
                    "role": "user",
                    "text": turn.message,
                    "references": [item.public() for item in references],
                },
                "assistant": {
                    "id": f"reply-{turn.clientTurnId}",
                    "role": "assistant",
                    "text": reply_text,
                    **({"canvasRun": run} if run else {}),
                    **({"profileCard": proposal["profileCard"]} if proposal.get("profileCard") else {}),
                    **({"approach": approach} if approach else {}),
                    **({"steps": public_steps} if public_steps else {}),
                    "references": proposal["references"],
                    "modelInput": model_input,
                },
                "proposal": proposal,
            }
            return {"data": await conversation.finish_turn(scope, claim, exchange)}
        except BaseException:
            try:
                await conversation.release_turn(scope, claim)
            except SQLAlchemyError as error:
                logger.warning("Creative assistant could not release a turn (%s)", type(error).__name__)
            raise
        finally:
            lease.cancel()
            await asyncio.gather(lease, return_exceptions=True)

    async def start_turn(request: Request, project_id: str, turn: TurnInput) -> turn_stream.TurnKey:
        scope, references, saved_options = await prepare_turn(request, project_id, turn)

        async def produce(on_delta: Callable[[str], Awaitable[None]], on_update: CreativeUpdateSink) -> dict:
            return await finish_reply(request, project_id, turn, scope, references, saved_options, on_delta, on_update)

        await turn_stream.start(scope, turn, [item.public() for item in references], produce)
        return scope, turn.clientTurnId

    def streaming(key: turn_stream.TurnKey) -> StreamingResponse:
        return StreamingResponse(
            turn_stream.frames(key),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no"},
        )

    @router.post("/conversation")
    async def send(request: Request, project_id: str, turn: TurnInput) -> dict[str, Any]:
        key = await start_turn(request, project_id, turn)
        async for frame in turn_stream.frames(key):
            if frame.startswith("event: done\n"):
                return json.loads(frame.partition("data: ")[2])
            if frame.startswith("event: error\n"):
                error = json.loads(frame.partition("data: ")[2])
                raise CreativeError(error["code"], error["status"])
        raise CreativeError("CREATIVE_REPLY_INTERRUPTED", 503)

    @router.post("/conversation/stream", response_class=StreamingResponse)
    async def stream(request: Request, project_id: str, turn: TurnInput) -> StreamingResponse:
        return streaming(await start_turn(request, project_id, turn))

    @router.get("/conversation/turns/{turn_id}/stream", response_class=StreamingResponse)
    async def resume(
        request: Request,
        project_id: str,
        turn_id: str,
        scopeKey: Annotated[str, Query(min_length=1, max_length=192)],
        topic: CreativeTopic,
    ) -> StreamingResponse:
        trusted = await _checked_context(generation, request, project_id, topic, manage=False)
        key = (_conversation_id(trusted, project_id, topic, scopeKey), turn_id)
        await turn_stream.read_turn(key)
        return streaming(key)

    @router.post("/conversation/turns/{turn_id}/stop")
    async def stop(
        request: Request,
        project_id: str,
        turn_id: str,
        scopeKey: Annotated[str, Query(min_length=1, max_length=192)],
        topic: CreativeTopic,
    ) -> dict:
        trusted = await _checked_context(generation, request, project_id, topic, manage=True)
        key = (_conversation_id(trusted, project_id, topic, scopeKey), turn_id)
        await turn_stream.stop(key)
        return {"data": await turn_stream.read_turn(key)}

    @router.post("/conversation/turns/{turn_id}/apply-shot")
    async def apply_shot(request: Request, project_id: str, turn_id: str, body: ApplyShotInput) -> dict:
        trusted = await _checked_context(generation, request, project_id, "shot", manage=True)
        scope = _conversation_id(trusted, project_id, "shot", body.scopeKey)
        cached = await turn_stream.applied_result((scope, turn_id), body.replacement)
        if cached is not None:
            return {"data": cached}
        target = await conversation.shot_proposal(scope, turn_id)
        if storyboard is None:
            raise CreativeError("CREATIVE_SERVICE_UNAVAILABLE", 503)
        access = await storyboard.access_context(request, project_id=project_id)
        try:
            applied = await asyncio.to_thread(
                storyboard.apply_shot_description,
                access,
                target["board"],
                target["shot"],
                target["version"],
                body.replacement,
                digest([scope, turn_id]),
            )
        except StoryboardError as error:
            raise CreativeError("CREATIVE_REVISION_CHANGED", 409) from error
        await turn_stream.remember_applied((scope, turn_id), body.replacement, applied)
        return {"data": applied}

    @router.post("/references", status_code=201)
    async def upload(request: Request, project_id: str) -> dict[str, Any]:
        trusted = await generation.context_for(request, project_id, "project.view")
        if not any(f"{permission}.manage" in trusted.permissions for permission in _SCOPE_PERMISSION.values()):
            raise CreativeError("PERMISSION_DENIED", 403)
        form = await _form_data(request)
        try:
            topic = form.get("topic")
            file = form.get("file")
            if not isinstance(topic, str) or topic not in _SCOPE_PERMISSION or not isinstance(file, UploadFile):
                raise CreativeError("CREATIVE_INPUT_INVALID")
            expected_workspace = request.headers.get("X-Workspace-Id")
            if expected_workspace and expected_workspace != trusted.workspace_id:
                raise CreativeError("CREATIVE_SCOPE_CHANGED", 409)
            if f"{_SCOPE_PERMISSION[topic]}.manage" not in trusted.permissions:
                raise CreativeError("PERMISSION_DENIED", 403)
            if file.size is not None and file.size > MAX_UPLOAD_BYTES:
                raise CreativeError("CREATIVE_REFERENCE_TOO_LARGE", 413)
            result = await store_reference(
                available_store(),
                workspace_id=trusted.workspace_id,
                project_id=project_id,
                actor_id=trusted.actor_id,
                topic=topic,
                filename=file.filename or "",
                blocks=_file_blocks(file),
            )
            return {"data": result.public()}
        finally:
            await form.close()

    @router.get("/references/{reference_id}")
    async def reference_file(
        request: Request, project_id: str, topic: CreativeTopic, reference_id: str
    ) -> FileResponse:
        trusted = await _checked_context(generation, request, project_id, topic, manage=False)
        reference = await _reference(trusted, project_id, topic, reference_id)
        file = await asyncio.to_thread(resolve_verified_file, available_store(), reference)
        return FileResponse(
            file,
            media_type=reference.media_type,
            filename=reference.name,
            content_disposition_type="inline",
            headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
        )

    async def own_video(request: Request, project_id: str, reference_id: str):
        trusted = await _checked_context(generation, request, project_id, "shot", manage=True)
        reference = await _reference(trusted, project_id, "shot", reference_id)
        if reference.kind != "video":
            raise CreativeError("CREATIVE_REFERENCE_FORMAT")
        file = await asyncio.to_thread(resolve_verified_file, available_store(), reference)
        return reference, file

    @router.get("/references/{reference_id}/cuts")
    async def inspect_video(request: Request, project_id: str, reference_id: str):
        _, file = await own_video(request, project_id, reference_id)
        return {"data": await reference_cuts(file)}

    @router.post("/references/{reference_id}/shots")
    async def apply_reference_shots(request: Request, project_id: str, reference_id: str, body: ApplyReferenceSegments):
        reference, file = await own_video(request, project_id, reference_id)
        if storyboard is None:
            raise CreativeError("CREATIVE_SERVICE_UNAVAILABLE", 503)
        key = request.headers.get("Idempotency-Key", "").strip()
        if not 1 <= len(key) <= 128:
            raise CreativeError("CREATIVE_INPUT_INVALID")
        access = await storyboard.access_context(request, project_id=project_id)
        video = await reference_video_info(file)
        if body.segments[-1].endMs > max(1, round(video.length * 1000)):
            raise CreativeError("CREATIVE_REFERENCE_RANGE_INVALID", 422)
        drafts = [
            ShotDraft(
                shot_number=f"R-{index:02d}",
                duration_ms=part.endMs - part.startMs,
                prompt=part.picture,
                camera_movement=part.camera or None,
                dialogue=part.dialogue,
                reference_clips=(
                    ReferenceClip(
                        referenceId=reference.id,
                        ownerId=reference.actor_id,
                        fileName=reference.name,
                        startMs=part.startMs,
                        endMs=part.endMs,
                        sound=part.sound,
                    ),
                ),
            )
            for index, part in enumerate(body.segments, 1)
        ]
        key = digest(["reference-cuts", access.actor_id, key])
        try:
            if body.boardId is not None and body.boardVersion is not None:
                mutation = await asyncio.to_thread(
                    storyboard.service.append_reference_shots,
                    access,
                    body.boardId,
                    body.episodeId,
                    body.boardVersion,
                    drafts,
                    key,
                )
            else:
                project = await asyncio.to_thread(get_project_manager().load_project, project_id, read_only=True)
                if not any(str(entry["episode"]) == body.episodeId for entry in ordered_episode_entries(project)):
                    raise CreativeError("REFERENCE_EPISODE_MISMATCH", 422)
                mutation = await asyncio.to_thread(
                    storyboard.service.create_storyboard,
                    access,
                    episode_id=body.episodeId,
                    shots=drafts,
                    idempotency_key=key,
                )
        except (VersionConflict, FrozenStoryboardViolation, IdempotencyConflict) as error:
            raise CreativeError(error.code, 409) from error
        except PermissionDenied as error:
            raise CreativeError(error.code, 403) from error
        except StoryboardNotFound as error:
            raise CreativeError(error.code, 404) from error
        except StoryboardError as error:
            raise CreativeError(error.code, 422) from error
        board = mutation.storyboard
        return {
            "data": {
                "boardId": board.storyboard_id,
                "version": board.version,
                "firstShotId": board.shots[-len(drafts)].shot_id,
                "count": len(drafts),
            }
        }

    @router.get("/shot-references/{board_id}/{shot_id}/{reference_id}")
    async def saved_clip_file(request: Request, project_id: str, board_id: str, shot_id: str, reference_id: str):
        trusted = await _checked_context(generation, request, project_id, "shot", manage=False)
        if storyboard is None:
            raise CreativeError("CREATIVE_SERVICE_UNAVAILABLE", 503)
        access = await storyboard.access_context(request, project_id=project_id)
        try:
            board = await asyncio.to_thread(storyboard.service.get_storyboard, access, board_id)
        except StoryboardNotFound as error:
            raise CreativeError("CREATIVE_REFERENCE_UNAVAILABLE", 404) from error
        clip = next(
            (
                clip
                for shot in board.shots
                if shot.shot_id == shot_id
                for clip in shot.reference_clips
                if clip.referenceId == reference_id
            ),
            None,
        )
        if clip is None:
            raise CreativeError("CREATIVE_REFERENCE_UNAVAILABLE", 404)
        reference = await get_reference(trusted.workspace_id, project_id, clip.ownerId, clip.referenceId)
        if reference is None or reference.topic != "shot" or reference.kind != "video":
            raise CreativeError("CREATIVE_REFERENCE_UNAVAILABLE", 404)
        file = await asyncio.to_thread(resolve_verified_file, available_store(), reference)
        return FileResponse(
            file,
            media_type=reference.media_type,
            filename=reference.name,
            content_disposition_type="inline",
            headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
        )

    return router
