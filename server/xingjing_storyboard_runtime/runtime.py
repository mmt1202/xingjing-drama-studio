from __future__ import annotations

import inspect
import json
import os
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from hashlib import sha256
from typing import Literal, cast
from uuid import uuid4

from fastapi import Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import create_engine, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from lib import ai_runtime
from lib.episode_ledger import ordered_episode_entries
from lib.project_manager import get_project_manager
from lib.text_backends.base import DEFAULT_MAX_OUTPUT_TOKENS, TextGenerationRequest, TextTaskType
from lib.text_generator import TextGenerator
from lib.text_utils import strip_json_code_fences
from server.xingjing_assets.joint_speech import extracted_joint_speakers
from server.xingjing_assets.speaker_labels import joint_speaker_names
from server.xingjing_assets.visual_identity import VisualIdentity
from server.xingjing_assets_persistence import AssetScope, SqlAlchemyAssetRepository
from server.xingjing_assets_persistence.repository import AssetRow
from server.xingjing_content.models import (
    ScriptVersion,
    director_confirmation_from_dict,
    director_version_from_dict,
)
from server.xingjing_content.parser import parse_script
from server.xingjing_content.recognition import scene_heading
from server.xingjing_content_persistence.repository import (
    DirectorConfirmationRow,
    DirectorVersionRow,
    ScriptRow,
    ScriptVersionRow,
)
from server.xingjing_identity_context import (
    PlatformSessionGateway,
    TrustedWorkspaceContext,
    TrustedWorkspaceContextResolver,
)
from server.xingjing_platform_persistence.persistence import ProjectRow
from server.xingjing_storyboard.directions import ShotDirections
from server.xingjing_storyboard.errors import ContractViolation
from server.xingjing_storyboard.models import AssetKind as StoryboardAssetKind
from server.xingjing_storyboard.models import (
    AssetReference,
    ShotContinuityChange,
    ShotSourceAnchor,
    StoryboardSourceContext,
)
from server.xingjing_storyboard.ports import (
    AssetReferenceFailure,
    AssetReferenceValidator,
    AuditEvent,
    StoryboardRepository,
)
from server.xingjing_storyboard.quality import QualityPolicy
from server.xingjing_storyboard.service import AccessContext, ShotDraft, ShotEdit, SmartDraftResult, StoryboardService
from server.xingjing_storyboard_persistence import (
    SqlAlchemyPromptTemplateRepository,
    SqlAlchemySmartStoryboardRequestRepository,
    SqlAlchemyStoryboardRepository,
    SqlAlchemyStoryboardUploadRepository,
)
from server.xingjing_storyboard_persistence.candidate_review import CandidateReviews
from server.xingjing_storyboard_persistence.canvas_repository import CanvasRepository
from server.xingjing_storyboard_persistence.continuity_repository import SqlAlchemyContinuityRepository
from server.xingjing_storyboard_storage import LocalStoryboardObjectStorage, ObjectNotFound

from .continuity import StoryContinuity

TrustedContextResolver = Callable[[Request], TrustedWorkspaceContext | Awaitable[TrustedWorkspaceContext]]
SessionFactory = Callable[[], Session]


class StoryboardRuntimeConfigurationError(RuntimeError):
    """生产分镜运行时缺少明确配置时的失败信号。"""


class _ScriptContinuityChange(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    subject: str = Field(min_length=1, max_length=128)
    attribute: str = Field(min_length=1, max_length=64)
    value: str = Field(min_length=1, max_length=600)
    effective_from: Literal["thisShot", "afterShot"]
    paragraph_id: str = Field(min_length=1, max_length=128)
    evidence: str = Field(min_length=1, max_length=600)


class _SmartShot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_scene_index: int = Field(ge=1)
    source_paragraph_ids: list[str] = Field(default_factory=list, max_length=200)
    shot_number: str = Field(min_length=1, max_length=64)
    duration_ms: int = Field(ge=500, le=120_000)
    dialogue: str = Field(max_length=20_000)
    shot_size: str = Field(min_length=1, max_length=128)
    camera_movement: str = Field(min_length=1, max_length=256)
    prompt: str = Field(min_length=1, max_length=12_000)
    cost_tier: str = Field(min_length=1, max_length=64)
    asset_ids: list[str] = Field(default_factory=list, max_length=64)
    continuity_changes: list[_ScriptContinuityChange] = Field(default_factory=list, max_length=12)
    production_directions: ShotDirections | None = None


class _SmartStoryboard(BaseModel):
    model_config = ConfigDict(extra="forbid")

    shots: list[_SmartShot] = Field(min_length=1, max_length=200)


def _validated_smart_drafts(
    output: _SmartStoryboard,
    *,
    script: ScriptVersion,
    has_paragraph_ids: bool,
    references: dict[str, AssetReference],
    provider: str,
    model: str,
    character_names: set[str] | None = None,
    require_directions: bool = False,
) -> tuple[ShotDraft, ...]:
    expected_scenes = set(range(1, len(script.scenes) + 1))
    returned_scenes = {item.source_scene_index for item in output.shots}
    if returned_scenes != expected_scenes:
        raise ContractViolation(
            "SMART_STORYBOARD_SCENE_COVERAGE_INVALID",
            details={
                "missing": sorted(expected_scenes - returned_scenes),
                "unknown": sorted(returned_scenes - expected_scenes),
            },
        )
    shot_numbers = [item.shot_number.strip() for item in output.shots]
    if len(set(shot_numbers)) != len(shot_numbers):
        raise ContractViolation("SMART_STORYBOARD_DUPLICATE_SHOT_NUMBER")
    offsets = {item.target_id: item for item in script.source_mappings}
    headings: list[tuple[int, str]] = []
    start = 0
    for line in script.source_content.splitlines(keepends=True):
        stripped = line.strip()
        if stripped and scene_heading(stripped):
            headings.append((start + len(line) - len(line.lstrip()), stripped))
        start += len(line)
    drafts: list[ShotDraft] = []
    for item in output.shots:
        scene = script.scenes[item.source_scene_index - 1]
        paragraph_ids = set(item.source_paragraph_ids)
        if has_paragraph_ids and (
            not paragraph_ids or not paragraph_ids.issubset(p.paragraph_id for p in scene.paragraphs)
        ):
            raise ContractViolation("SMART_STORYBOARD_SOURCE_PARAGRAPH_INVALID")
        anchors = tuple(
            ShotSourceAnchor(
                scene.scene_id,
                scene.heading.location,
                p.paragraph_id,
                p.kind,
                p.source_text,
                offsets[p.paragraph_id].source_start,
                offsets[p.paragraph_id].source_end,
                *headings[item.source_scene_index - 1],
            )
            for p in scene.paragraphs
            if has_paragraph_ids and p.paragraph_id in paragraph_ids
        )
        unknown_assets = sorted(set(item.asset_ids) - references.keys())
        if unknown_assets:
            raise ContractViolation(
                "SMART_STORYBOARD_ASSET_REFERENCE_INVALID",
                details={"assetIds": unknown_assets},
            )
        directions = item.production_directions
        if directions is None and require_directions:
            raise ContractViolation("SMART_STORYBOARD_DIRECTIONS_MISSING", details={"shot": item.shot_number})
        if directions is not None:
            texts = {anchor.paragraph_id: anchor.text for anchor in anchors}
            if any(cue.quote not in texts.get(cue.paragraphId, "") for cue in directions.evidence):
                raise ContractViolation("SMART_STORYBOARD_SOURCE_PARAGRAPH_INVALID", details={"shot": item.shot_number})
            if {ref.assetId for ref in directions.references} != set(item.asset_ids):
                raise ContractViolation("SMART_STORYBOARD_ASSET_REFERENCE_INVALID", details={"shot": item.shot_number})
        action_by_id = {
            anchor.paragraph_id: anchor.text for anchor in anchors if anchor.kind in {"action", "narration"}
        }
        updates = tuple(
            dict.fromkeys(
                ShotContinuityChange(
                    change.subject,
                    change.attribute,
                    change.value,
                    change.effective_from,
                    change.paragraph_id,
                    change.evidence,
                )
                for change in item.continuity_changes
                if change.evidence in action_by_id.get(change.paragraph_id, "")
                and (change.subject in (character_names or ()) or change.subject in change.evidence)
            )
        )
        drafts.append(
            ShotDraft(
                shot_number=item.shot_number.strip(),
                duration_ms=item.duration_ms,
                dialogue=item.dialogue,
                shot_size=item.shot_size,
                camera_movement=item.camera_movement,
                prompt=item.prompt,
                model_strategy=f"{provider}/{model}",
                cost_tier=item.cost_tier,
                source_anchors=anchors,
                continuity_changes=updates,
                production_directions=directions,
                asset_references=tuple(references[asset_id] for asset_id in dict.fromkeys(item.asset_ids)),
            )
        )
    return tuple(drafts)


class StoryboardRuntime:
    """组合 M05 领域服务、SQLAlchemy 仓储与可信身份上下文。

    此边界只接受平台会话解析器提供的可信上下文；客户端身份头不参与
    ``AccessContext`` 的构造。HTTP 路由在其他切片中挂载。
    """

    def __init__(
        self,
        *,
        repository: StoryboardRepository,
        asset_validator: AssetReferenceValidator,
        context_resolver: TrustedContextResolver,
        upload_store: ProductionStoryboardUploadStore,
        session_factory: SessionFactory,
        close: Callable[[], None] | None = None,
        quality_policy: QualityPolicy | None = None,
    ) -> None:
        self.service = StoryboardService(repository, asset_validator, quality_policy=quality_policy)
        self.repository = repository
        self.audit_repository = repository if isinstance(repository, SqlAlchemyStoryboardRepository) else None
        self._context_resolver = context_resolver
        self.upload_store = upload_store
        self.prompt_repository = SqlAlchemyPromptTemplateRepository(session_factory)
        self.smart_storyboard_requests = SqlAlchemySmartStoryboardRequestRepository(session_factory)
        self._session_factory = session_factory
        self.canvases = CanvasRepository(session_factory)
        self.candidate_reviews = CandidateReviews(session_factory)
        self._close = close
        self.continuity = StoryContinuity(
            repository, SqlAlchemyContinuityRepository(session_factory), self.continuity_identities
        )

    async def access_context(self, request: Request, *, project_id: str) -> AccessContext:
        trusted = self._context_resolver(request)
        if inspect.isawaitable(trusted):
            trusted = await trusted
        return AccessContext(
            tenant_id=trusted.tenant_id,
            workspace_id=trusted.workspace_id,
            project_id=project_id,
            actor_id=trusted.actor_id,
            request_id=trusted.request_id,
            permissions=trusted.permissions,
        )

    @property
    def trusted_context_resolver(self) -> TrustedContextResolver:
        return self._context_resolver

    def shot_writing_context(self, access: AccessContext, board_id: str, shot_id: str, version: int) -> dict:
        board = self.service.get_storyboard(access, board_id)
        if board.version != version:
            raise ContractViolation("STORYBOARD_VERSION_CONFLICT")
        shot = next((item for item in board.shots if item.shot_id == shot_id), None)
        if shot is None:
            raise ContractViolation("SHOT_NOT_FOUND")
        neighbors = [item for item in board.shots if abs(item.position - shot.position) == 1]
        names = self.asset_names(access, {ref.asset_id for item in [shot, *neighbors] for ref in item.asset_references})
        purposes = (
            {ref.assetId: ref.purpose for ref in shot.production_directions.references}
            if shot.production_directions
            else {}
        )
        return {
            "prompt": shot.prompt,
            "sourceText": "\n".join(anchor.text for anchor in shot.source_anchors)[:16000]
            if "script.view" in access.permissions
            else "",
            "dialogue": shot.dialogue,
            "framing": shot.shot_size,
            "cameraMove": shot.camera_movement,
            "durationMs": shot.duration_ms,
            "continuity": [
                {key: value for key, value in fact.items() if key != "evidence" or "script.view" in access.permissions}
                for fact in self.continuity.for_shot(access, board, shot)
            ],
            "boundAssets": [
                {
                    "name": names[ref.asset_id],
                    "kind": ref.kind.value,
                    "versionId": ref.asset_version_id,
                    "plannedUse": purposes.get(ref.asset_id),
                }
                for ref in shot.asset_references
                if ref.asset_id in names
            ],
            "adjacentShots": [
                {
                    "relation": "previous" if neighbor.position < shot.position else "next",
                    "shotNumber": neighbor.shot_number,
                    "position": neighbor.position,
                    "description": neighbor.prompt[:1500],
                    "boundAssets": [
                        {"name": names[ref.asset_id], "kind": ref.kind.value, "versionId": ref.asset_version_id}
                        for ref in neighbor.asset_references
                        if ref.asset_id in names
                    ],
                }
                for neighbor in neighbors
            ],
        }

    def apply_shot_description(
        self, access: AccessContext, board_id: str, shot_id: str, version: int, replacement: str, key: str
    ) -> dict:
        board = self.service.get_storyboard(access, board_id)
        source = next((item for item in board.shots if item.shot_id == shot_id), None)
        if source is None:
            raise ContractViolation("SHOT_NOT_FOUND")
        from_frozen = bool(board.frozen_snapshot and board.frozen_snapshot.source_version == version)
        if from_frozen:
            draft = self.service.revise_frozen_storyboard(
                access,
                storyboard_id=board_id,
                expected_version=version,
                keep_visuals=True,
                idempotency_key=key + "-draft",
            ).storyboard
            shot_id = next(item.shot_id for item in draft.shots if item.position == source.position)
            board_id, version = draft.storyboard_id, 1
        saved = self.service.batch_edit(
            access,
            storyboard_id=board_id,
            expected_version=version,
            edits=[ShotEdit(shot_id=shot_id, prompt=replacement)],
            idempotency_key=key + "-edit",
        )
        return {
            "storyboardId": board_id,
            "shotId": shot_id,
            "episodeId": board.episode_id,
            "shotNo": source.shot_number,
            "version": saved.storyboard.version,
            "revisionCreated": from_frozen,
        }

    def asset_names(self, context: AccessContext, ids: set[str]) -> dict[str, str]:
        if not ids or "asset.view" not in context.permissions:
            return {}
        with self._session_factory() as session:
            rows = session.execute(
                select(AssetRow.asset_id, AssetRow.name).where(
                    AssetRow.tenant_id == context.tenant_id,
                    AssetRow.workspace_id == context.workspace_id,
                    AssetRow.owner_project_id == context.project_id,
                    AssetRow.asset_id.in_(ids),
                )
            )
            return dict(rows.tuples().all())

    def continuity_identities(self, context: AccessContext) -> dict[str, VisualIdentity]:
        if "asset.view" not in context.permissions:
            return {}
        return SqlAlchemyAssetRepository(self._session_factory).visual_identities(
            AssetScope(context.tenant_id, context.workspace_id), context.project_id
        )

    def project_scope_authorizer(self, trusted: TrustedWorkspaceContext, project_id: str) -> bool:
        """确认路径项目属于身份服务选定的工作区，失败时不得放行。"""
        try:
            with self._session_factory() as session:
                return (
                    session.scalar(
                        select(ProjectRow.id).where(
                            ProjectRow.id == project_id,
                            ProjectRow.tenant_id == trusted.tenant_id,
                            ProjectRow.workspace_id == trusted.workspace_id,
                            ProjectRow.deleted_at.is_(None),
                        )
                    )
                    is not None
                )
        except Exception as error:
            raise StoryboardRuntimeConfigurationError("PROJECT_SCOPE_AUTHORIZATION_UNAVAILABLE") from error

    @staticmethod
    def check_episode_binding(
        context: AccessContext, episode_id: str, script_version_id: str, asset_snapshot_id: str
    ) -> None:
        project = get_project_manager().load_project(context.project_id, read_only=True)
        entry = next((item for item in ordered_episode_entries(project) if str(item["episode"]) == episode_id), None)
        binding = entry.get("production") if entry else None
        if not isinstance(binding, dict) or (binding.get("scriptVersionId"), binding.get("assetSnapshotId")) != (
            script_version_id,
            asset_snapshot_id,
        ):
            raise ContractViolation("EPISODE_STORYBOARD_INPUTS_CHANGED")

    async def generate_smart_drafts(
        self,
        context: AccessContext,
        script_version_id: str,
        asset_snapshot_id: str,
        idempotency_key: str,
    ) -> SmartDraftResult:
        """Use the configured text model to derive validated drafts from frozen inputs."""
        if "@" not in script_version_id:
            raise ContractViolation("FROZEN_SCRIPT_VERSION_ID_INVALID")
        script_id, number_text = script_version_id.rsplit("@", 1)
        if not script_id.strip() or not number_text.isdigit() or int(number_text) < 1:
            raise ContractViolation("FROZEN_SCRIPT_VERSION_ID_INVALID")
        if not asset_snapshot_id.strip():
            raise ContractViolation("ASSET_SNAPSHOT_ID_REQUIRED")
        if not idempotency_key.strip():
            raise ContractViolation("IDEMPOTENCY_KEY_REQUIRED")
        previous = self.smart_storyboard_requests.submission_for(context.scope, idempotency_key)
        previous_input = previous.payload if previous else None
        pinned_source = None
        if previous_input is not None:
            raw_context = previous_input.get("sourceContext")
            if not isinstance(raw_context, dict):
                raise ContractViolation("SMART_STORYBOARD_SOURCE_CONTEXT_MISSING")
            pinned_source = StoryboardSourceContext.from_dict(cast(dict[str, object], raw_context))
            if (
                pinned_source.script_version_id != script_version_id
                or pinned_source.asset_snapshot_id != asset_snapshot_id
            ):
                raise ContractViolation("IDEMPOTENCY_KEY_REUSED")
        version_number = int(number_text)
        try:
            with self._session_factory() as session:
                script = session.scalar(
                    select(ScriptRow).where(
                        ScriptRow.workspace_id == context.workspace_id,
                        ScriptRow.project_id == context.project_id,
                        ScriptRow.script_id == script_id,
                    )
                )
                if script is None:
                    raise ContractViolation("FROZEN_SCRIPT_VERSION_NOT_FOUND")
                if previous_input is None and script.locked_version_number != version_number:
                    raise ContractViolation("FROZEN_SCRIPT_VERSION_NOT_FOUND")
                project = session.scalar(
                    select(ProjectRow).where(
                        ProjectRow.id == context.project_id,
                        ProjectRow.tenant_id == context.tenant_id,
                        ProjectRow.workspace_id == context.workspace_id,
                        ProjectRow.deleted_at.is_(None),
                    )
                )
                if project is None:
                    raise ContractViolation("PROJECT_NOT_FOUND")
                version = session.scalar(
                    select(ScriptVersionRow).where(
                        ScriptVersionRow.workspace_id == context.workspace_id,
                        ScriptVersionRow.script_id == script_id,
                        ScriptVersionRow.number == version_number,
                    )
                )
                if version is None:
                    raise ContractViolation("FROZEN_SCRIPT_VERSION_NOT_FOUND")
                parsed = parse_script(
                    version.source_content,
                    version_number=version_number,
                    change_summary="storyboard.smart_draft",
                )
                if parsed.validation_errors:
                    raise ContractViolation(
                        "FROZEN_SCRIPT_INVALID",
                        details={"issues": [item.code for item in parsed.validation_errors]},
                    )
                candidates = tuple(
                    director_version_from_dict(row.payload)
                    for row in session.scalars(
                        select(DirectorVersionRow)
                        .where(
                            DirectorVersionRow.workspace_id == context.workspace_id,
                            DirectorVersionRow.script_id == script_id,
                        )
                        .order_by(DirectorVersionRow.number)
                    )
                )
                confirmations = tuple(
                    director_confirmation_from_dict(row.payload)
                    for row in session.scalars(
                        select(DirectorConfirmationRow)
                        .where(
                            DirectorConfirmationRow.workspace_id == context.workspace_id,
                            DirectorConfirmationRow.script_id == script_id,
                        )
                        .order_by(DirectorConfirmationRow.sequence)
                    )
                )
                candidate = (
                    next(
                        (
                            item
                            for item in candidates
                            if pinned_source and item.id == pinned_source.director_candidate_id
                        ),
                        None,
                    )
                    if pinned_source
                    else candidates[-1]
                    if candidates
                    else None
                )
                confirmation = next(
                    (
                        item
                        for item in reversed(confirmations)
                        if candidate
                        and item.candidate_id == candidate.id
                        and (pinned_source is None or item.id == pinned_source.director_confirmation_id)
                    ),
                    None,
                )
                source_digest = sha256(version.source_content.encode("utf-8")).hexdigest()
                if (
                    candidate is None
                    or confirmation is None
                    or not confirmation.matches(candidate, script_version_id, source_digest)
                ):
                    raise ContractViolation("DIRECTOR_CONFIRMATION_REQUIRED")
                source_context = StoryboardSourceContext(
                    script_version_id,
                    source_digest,
                    asset_snapshot_id,
                    confirmation.id,
                    candidate.id,
                    confirmation.profile_digest,
                )
                if pinned_source is not None and source_context != pinned_source:
                    raise ContractViolation("SMART_STORYBOARD_SOURCE_CONTEXT_MISMATCH")
                director_profile = asdict(candidate.profile)
                director_profile["production_constraints"] = list(candidate.profile.production_constraints)
        except SQLAlchemyError as error:
            raise ContractViolation("SMART_STORYBOARD_SOURCE_UNAVAILABLE") from error

        asset_repository = SqlAlchemyAssetRepository(self._session_factory)
        scope = AssetScope(context.tenant_id, context.workspace_id)
        members = asset_repository.snapshot_members(scope, context.project_id, asset_snapshot_id)
        if not members:
            raise ContractViolation("ASSET_SNAPSHOT_NOT_FOUND")
        expected_digest = sha256(version.source_content.encode("utf-8")).hexdigest()
        if any(
            snapshot.script_version_id != script_version_id
            or snapshot.workspace_id != context.workspace_id
            or snapshot.project_id != context.project_id
            or snapshot.content_sha256 != expected_digest
            for _, snapshot in members
        ):
            raise ContractViolation("ASSET_SNAPSHOT_SCRIPT_MISMATCH")
        snapshot_assets = tuple(item for item, _ in members)
        if previous_input is None:
            snapshot_assets = tuple(item for item in snapshot_assets if not extracted_joint_speakers(item))

        references = {
            item.asset_id: AssetReference(item.asset_id, item.current_version_id, StoryboardAssetKind(item.kind.value))
            for item in snapshot_assets
        }
        if not parsed.scenes:
            raise ContractViolation("FROZEN_SCRIPT_HAS_NO_SCENES")
        prompt_input = {
            "paragraphAnchors": True,
            "separateMediaDirections": True,
            "directorProfile": director_profile,
            "productionSettings": {
                key: project.configuration[key]
                for key in ("aspectRatio", "visualStyle", "generationMode")
                if project.configuration.get(key)
            },
            "scenes": [
                {
                    "index": index,
                    "heading": {
                        "location": scene.heading.location,
                        "timeOfDay": scene.heading.time_of_day,
                        "setting": scene.heading.setting,
                    },
                    "paragraphs": [
                        {
                            "id": paragraph.paragraph_id,
                            "speaker": paragraph.speaker,
                            "text": paragraph.text,
                            **(
                                {"jointSpeakers": participants}
                                if previous_input is None
                                and paragraph.speaker
                                and (participants := joint_speaker_names(paragraph.speaker))
                                else {}
                            ),
                        }
                        for paragraph in scene.paragraphs
                    ],
                }
                for index, scene in enumerate(parsed.scenes, 1)
            ],
            "assets": [
                {
                    "id": item.asset_id,
                    "name": item.name,
                    "kind": item.kind.value,
                    "versionId": item.current_version_id,
                    "description": str(item.current_version.content.get("description") or "")[:2000],
                    "details": {
                        key: value[:500]
                        for key, value in item.current_version.content.items()
                        if key
                        in {
                            "appearance",
                            "speakingStyle",
                            "environment",
                            "lighting",
                            "timeOfDay",
                            "material",
                            "continuity",
                            "purpose",
                            "setting",
                            "timbre",
                            "emotion",
                        }
                        and isinstance(value, str)
                        and value.strip()
                    },
                }
                for item in snapshot_assets
            ],
        }
        if previous_input is None:
            prior_facts = self.continuity.before_bound_script(context, script_version_id, asset_snapshot_id)
            if prior_facts:
                prompt_input["continuityFromPriorEpisodes"] = [
                    {key: fact[key] for key in ("subject", "attribute", "value")} for fact in prior_facts
                ]
        if previous_input is not None:
            stored_prompt = previous_input.get("promptInput")
            if not isinstance(stored_prompt, dict) or stored_prompt.get("directorProfile") != director_profile:
                raise ContractViolation("SMART_STORYBOARD_SOURCE_CONTEXT_MISMATCH")
            prompt_input = cast(dict[str, object], stored_prompt)
            stored_assets = prompt_input.get("assets")
            if not isinstance(stored_assets, list):
                raise ContractViolation("SMART_STORYBOARD_SOURCE_CONTEXT_MISMATCH")
            references = {}
            by_id = {item.asset_id: item for item in snapshot_assets}
            for raw_asset in stored_assets:
                if not isinstance(raw_asset, dict):
                    raise ContractViolation("SMART_STORYBOARD_SOURCE_CONTEXT_MISMATCH")
                asset = by_id.get(str(raw_asset.get("id")))
                if (
                    asset is None
                    or not any(item.version_id == raw_asset.get("versionId") for item in asset.versions)
                    or asset.kind.value != raw_asset.get("kind")
                ):
                    raise ContractViolation("SMART_STORYBOARD_SOURCE_CONTEXT_MISMATCH")
                references[asset.asset_id] = AssetReference(
                    asset.asset_id, str(raw_asset["versionId"]), StoryboardAssetKind(asset.kind.value)
                )
        input_payload: dict[str, object] = {"sourceContext": source_context.to_dict(), "promptInput": prompt_input}
        base_key = f"storyboard:{idempotency_key}"
        execution_key = str(previous_input.get("aiRequestKey", base_key)) if previous_input else base_key
        explicit_options = ai_runtime.request_options.get().get("storyboard")
        failed = previous if previous and previous.status == "failed" and explicit_options is not None else None
        retry_of = None
        ai_execution = None
        if ai_runtime.resolve_execution:
            try:
                ai_execution = await ai_runtime.resolve_execution("storyboard", project.id, request_key=execution_key)
            except ValueError as error:
                if failed is None or error.args != ("AI_REQUEST_CONFLICT",):
                    raise
                # A different model may start a fresh execution only after the prior command definitively failed.
                identity = json.dumps(
                    [idempotency_key, failed.fingerprint, failed.attempts, explicit_options], sort_keys=True
                )
                execution_key = "storyboard-retry:" + sha256(identity.encode()).hexdigest()
                ai_execution = await ai_runtime.resolve_execution("storyboard", project.id, request_key=execution_key)
                retry_of = failed
            if failed and ai_execution and not failed.payload.get("aiExecution"):
                retry_of = failed
        if ai_execution:
            input_payload["aiExecution"] = ai_execution
        if execution_key != base_key:
            input_payload["aiRequestKey"] = execution_key
        fingerprint = sha256(
            json.dumps(
                {
                    "scriptVersionId": script_version_id,
                    "assetSnapshotId": asset_snapshot_id,
                    "input": prompt_input,
                    "sourceContext": source_context.to_dict(),
                    **({"aiExecution": ai_execution["id"]} if ai_execution else {}),
                },
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            ).encode()
        ).hexdigest()
        claim = self.smart_storyboard_requests.claim(
            context.scope,
            idempotency_key=idempotency_key,
            request_fingerprint=fingerprint,
            now=datetime.now(UTC),
            input_payload=input_payload,
            retry_of=retry_of,
        )
        if claim.status == "succeeded":
            if claim.result_payload is None:
                raise ContractViolation("SMART_STORYBOARD_RESULT_MISSING")
            generated_provider = str(claim.result_payload.get("provider") or "replayed")
            generated_model = str(claim.result_payload.get("model") or "replayed")
            output = _SmartStoryboard.model_validate(
                {key: value for key, value in claim.result_payload.items() if key not in {"provider", "model"}}
            )
        elif not claim.claimed:
            raise ContractViolation("SMART_STORYBOARD_REQUEST_IN_PROGRESS")
        else:
            try:
                generator = await TextGenerator.create(
                    TextTaskType.STORYBOARD, project_name=project.id, ai_execution=ai_execution
                )
                generated = await generator.generate(
                    TextGenerationRequest(
                        system_prompt=(
                            "你是影视分镜导演。只能使用输入中给出的场景与资产，"
                            "输出严格符合 JSON Schema 的可执行镜头列表。每个输入场景至少一个镜头，"
                            "有段落编号时，每镜 source_paragraph_ids 必须列出所表现的本场段落编号，至少一个。"
                            "asset_ids 只能引用输入资产 ID，不得虚构资产或媒体结果。"
                            "段落含 jointSpeakers 时，对同场角色分别引用他们的独立资产，按镜头实际出镜人物取用。"
                            "同一人物、地点和物件沿用已给出的资产；固定身份、空间布局、物件形制。"
                            "已发生的穿着、伤势、道具开合或转手、地点照明或陈设改变随剧情延续。服装属性用 wardrobe，开合用 lid。"
                            "若本镜动作或旁白明确建立或改变持续状态，将对应资产名称、属性、完整新状态、段落和逐字证据写入 continuity_changes。"
                            "已处于某状态用 thisShot，在本镜演出换装等变化用 afterShot。对白、回忆、假设或被否定的动作不作依据。"
                            "同一变化只在实际演出该动作的镜头标注一次；没有直接证据便返回空数组。"
                            "prompt 是简短的导演说明，写本镜观众必须看懂什么。"
                            "逐镜给出 production_directions：从已选段落逐字引用原文，将关键事实转换成可从成片辨认的视觉证据。"
                            "材质、人物左右、数量、缺口或尺寸有叙事意义时具体说明其可见位置与参照物。"
                            "资产资料与连续状态只约束其已确认的属性；references 为每个引用资产只指定这一镜借用的特征。"
                            "image 只写一帧的构图、景别、动作瞬间、光线、遮挡和主次。"
                            "video 写起幅、动作和运镜先后、保持静止的元素、落幅与前后镜衔接；在给定时长内可完成。"
                            "audio 区分原句和表演要求，写说话者、停顿、重音、应让出对白的环境声；没有台词可只写环境。"
                            "画幅只使用项目提供的真实规格。美术建议不得冒充原文事实，不编造台词、授权或参考图里看不见的内容。"
                        ),
                        prompt=(
                            "根据以下冻结剧本、导演配置和资产快照生成分镜草案。"
                            "镜头编号必须唯一，每种媒体按照自身用途单独编写。\n"
                            + json.dumps(prompt_input, ensure_ascii=False, separators=(",", ":"))
                        ),
                        response_schema=_SmartStoryboard,
                        max_output_tokens=DEFAULT_MAX_OUTPUT_TOKENS,
                    ),
                    project_name=project.id,
                )
                output = _SmartStoryboard.model_validate_json(strip_json_code_fences(generated.text))
                generated_provider = generated.provider
                generated_model = generated.model
            except ContractViolation:
                raise
            except Exception as error:
                self.smart_storyboard_requests.fail(
                    context.scope,
                    idempotency_key=idempotency_key,
                    request_fingerprint=fingerprint,
                    failure_reason=str(error),
                    now=datetime.now(UTC),
                )
                raise ContractViolation(
                    "SMART_STORYBOARD_MODEL_FAILED",
                    details={"reason": str(error)[:500]},
                ) from error

        try:
            drafts = _validated_smart_drafts(
                output,
                script=parsed,
                has_paragraph_ids=prompt_input.get("paragraphAnchors") is True,
                references=references,
                provider=generated_provider,
                model=generated_model,
                character_names={asset.name for asset in snapshot_assets if asset.kind.value == "character"},
                require_directions=prompt_input.get("separateMediaDirections") is True,
            )
        except ContractViolation as error:
            if claim.claimed:
                self.smart_storyboard_requests.fail(
                    context.scope,
                    idempotency_key=idempotency_key,
                    request_fingerprint=fingerprint,
                    failure_reason=str(error),
                    now=datetime.now(UTC),
                )
            raise
        if claim.claimed:
            stored_result = output.model_dump(mode="json")
            stored_result["provider"] = generated_provider
            stored_result["model"] = generated_model
            self.smart_storyboard_requests.succeed(
                context.scope,
                idempotency_key=idempotency_key,
                request_fingerprint=fingerprint,
                result_payload=stored_result,
                now=datetime.now(UTC),
            )
        return SmartDraftResult(drafts, source_context)

    def close(self) -> None:
        if self._close is not None:
            self._close()
            self._close = None


class PersistentAssetReferenceValidator:
    """Fails closed against the M04 SQLAlchemy asset source of truth."""

    def __init__(self, repository: SqlAlchemyAssetRepository) -> None:
        self._repository = repository

    def validate(
        self,
        *,
        tenant_id: str,
        workspace_id: str,
        project_id: str,
        references: tuple[AssetReference, ...],
    ) -> tuple[AssetReferenceFailure, ...]:
        try:
            scope = AssetScope(tenant_id, workspace_id)
            failures: list[AssetReferenceFailure] = []
            for reference in references:
                asset = self._repository.get(scope, reference.asset_id)
                if asset is None:
                    failures.append(
                        AssetReferenceFailure(reference.asset_id, reference.asset_version_id, "ASSET_NOT_FOUND")
                    )
                elif not any(version.version_id == reference.asset_version_id for version in asset.versions):
                    failures.append(
                        AssetReferenceFailure(reference.asset_id, reference.asset_version_id, "ASSET_VERSION_NOT_FOUND")
                    )
                elif asset.owner_project_id != project_id and not any(
                    right.permits(project_id) for right in asset.rights
                ):
                    failures.append(
                        AssetReferenceFailure(reference.asset_id, reference.asset_version_id, "ASSET_NOT_AUTHORIZED")
                    )
            return tuple(failures)
        except Exception as error:
            raise ContractViolation("ASSET_REFERENCE_VALIDATION_UNAVAILABLE") from error


@dataclass(frozen=True, slots=True)
class StoredUpload:
    upload_id: str
    filename: str
    content: bytes


class ProductionStoryboardUploadStore:
    """Coordinates object bytes with persistent M05 upload metadata."""

    def __init__(self, repository: SqlAlchemyStoryboardUploadRepository, storage: LocalStoryboardObjectStorage) -> None:
        self._repository = repository
        self._storage = storage

    def create(
        self,
        context: AccessContext,
        *,
        filename: str,
        media_type: str,
        size_bytes: int,
        content_sha256: str,
        idempotency_key: str,
    ) -> StoredUpload:
        self._require_idempotency_key(idempotency_key)
        upload_id = f"upload-{uuid4()}"
        object_key = f"imports/{upload_id}/content"
        now = datetime.now(UTC)
        metadata, replayed = self._repository.create(
            context.scope,
            upload_id=upload_id,
            object_key=object_key,
            filename=filename,
            media_type=media_type,
            size_bytes=size_bytes,
            sha256=content_sha256,
            source="storyboard_import",
            lifecycle="manual",
            idempotency_key=idempotency_key,
            fingerprint=self._fingerprint("create", filename, media_type, str(size_bytes), content_sha256),
            created_at=now,
            audit=self._audit(context, "storyboard.upload_created", upload_id, now),
        )
        if not replayed:
            self._storage.put_bytes(**self._scope(metadata), key=metadata.object_key, content=b"")
        return StoredUpload(metadata.upload_id, metadata.filename, b"")

    def put(self, context: AccessContext, upload_id: str, content: bytes) -> bool:
        metadata = self._repository.get(context.scope, upload_id)
        if metadata is None or metadata.status.value != "pending":
            return False
        if len(content) != metadata.size_bytes or sha256(content).hexdigest() != metadata.sha256:
            raise ContractViolation("UPLOAD_CONTENT_MISMATCH")
        self._storage.put_bytes(**self._scope(metadata), key=metadata.object_key, content=content)
        return True

    def complete(self, context: AccessContext, upload_id: str, *, idempotency_key: str) -> bool:
        self._require_idempotency_key(idempotency_key)
        metadata = self._repository.get(context.scope, upload_id)
        if metadata is None:
            return False
        try:
            stored = self._storage.get_bytes(**self._scope(metadata), key=metadata.object_key)
        except ObjectNotFound:
            return False
        now = datetime.now(UTC)
        self._repository.complete(
            context.scope,
            upload_id,
            size_bytes=stored.size_bytes,
            sha256=stored.sha256,
            idempotency_key=idempotency_key,
            fingerprint=self._fingerprint("complete", upload_id, stored.sha256),
            completed_at=now,
            audit=self._audit(context, "storyboard.upload_completed", upload_id, now),
        )
        return True

    def get(self, context: AccessContext, upload_id: str) -> StoredUpload | None:
        metadata = self._repository.get(context.scope, upload_id)
        if metadata is None or metadata.status.value not in {"completed", "consumed"}:
            return None
        try:
            stored = self._storage.get_bytes(**self._scope(metadata), key=metadata.object_key)
        except ObjectNotFound:
            return None
        if stored.size_bytes != metadata.size_bytes or stored.sha256 != metadata.sha256:
            raise ContractViolation("UPLOAD_OBJECT_INTEGRITY_MISMATCH")
        return StoredUpload(metadata.upload_id, metadata.filename, stored.content)

    def put_export(self, context: AccessContext, content: bytes, media_type: str, filename: str) -> str:
        export_id = sha256(content).hexdigest()
        scope = self._scope_from_context(context)
        self._storage.put_bytes(**scope, key=f"exports/{export_id}/content", content=content)
        self._storage.put_json(
            **scope,
            key=f"exports/{export_id}/metadata.json",
            value={"media_type": media_type, "filename": filename},
        )
        return export_id

    def get_export(self, context: AccessContext, export_id: str) -> tuple[bytes, str, str] | None:
        scope = self._scope_from_context(context)
        try:
            content = self._storage.get_bytes(**scope, key=f"exports/{export_id}/content").content
            metadata = self._storage.get_json(**scope, key=f"exports/{export_id}/metadata.json")
        except (ObjectNotFound, ValueError):
            return None
        if sha256(content).hexdigest() != export_id:
            return None
        return content, metadata["media_type"], metadata["filename"]

    @staticmethod
    def _scope(metadata: object) -> dict[str, str]:
        return {
            "tenant_id": getattr(metadata, "tenant_id"),
            "workspace_id": getattr(metadata, "workspace_id"),
            "project_id": getattr(metadata, "project_id"),
        }

    @staticmethod
    def _scope_from_context(context: AccessContext) -> dict[str, str]:
        return {"tenant_id": context.tenant_id, "workspace_id": context.workspace_id, "project_id": context.project_id}

    @staticmethod
    def _fingerprint(operation: str, *parts: str) -> str:
        return sha256("\0".join((operation, *parts)).encode()).hexdigest()

    @staticmethod
    def _require_idempotency_key(value: str) -> None:
        if not value.strip():
            raise ContractViolation("IDEMPOTENCY_KEY_REQUIRED")

    @staticmethod
    def _audit(context: AccessContext, action: str, object_id: str, occurred_at: datetime) -> AuditEvent:
        return AuditEvent(
            context.tenant_id,
            context.workspace_id,
            context.project_id,
            context.request_id,
            context.actor_id,
            action,
            object_id,
            "succeeded",
            occurred_at,
            {},
            {},
        )


def create_production_storyboard_runtime(
    asset_validator: AssetReferenceValidator | None = None,
    *,
    database_url: str | None = None,
    context_resolver: TrustedContextResolver | None = None,
    storage_root: str | None = None,
    quality_policy: QualityPolicy | None = None,
) -> StoryboardRuntime:
    """创建生产组合，不创建 schema，也不回退到内存或文件仓储。"""
    url = (database_url or os.environ.get("XINGJING_STORYBOARD_DATABASE_URL", "")).strip()
    if not url:
        raise StoryboardRuntimeConfigurationError("XINGJING_STORYBOARD_DATABASE_URL_REQUIRED")
    if "+aiosqlite" in url or "+asyncpg" in url:
        raise StoryboardRuntimeConfigurationError("XINGJING_STORYBOARD_DATABASE_URL_MUST_BE_SYNC")

    root = (storage_root or os.environ.get("XINGJING_STORYBOARD_STORAGE_ROOT", "")).strip()
    if not root:
        raise StoryboardRuntimeConfigurationError("XINGJING_STORYBOARD_STORAGE_ROOT_REQUIRED")
    try:
        engine = create_engine(url, pool_pre_ping=True)
        storage = LocalStoryboardObjectStorage(root)
    except (ModuleNotFoundError, OSError, SQLAlchemyError, ValueError) as error:
        raise StoryboardRuntimeConfigurationError("STORYBOARD_RUNTIME_DEPENDENCY_UNAVAILABLE") from error

    factory: SessionFactory = sessionmaker(engine, expire_on_commit=False)
    repository = SqlAlchemyStoryboardRepository(factory)
    uploads = SqlAlchemyStoryboardUploadRepository(factory)
    validator = asset_validator or PersistentAssetReferenceValidator(SqlAlchemyAssetRepository(factory))
    resolver = context_resolver or TrustedWorkspaceContextResolver(PlatformSessionGateway())
    return StoryboardRuntime(
        repository=repository,
        asset_validator=validator,
        context_resolver=resolver,
        upload_store=ProductionStoryboardUploadStore(uploads, storage),
        session_factory=factory,
        close=engine.dispose,
        quality_policy=quality_policy,
    )
