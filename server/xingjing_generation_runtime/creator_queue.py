"""Creator-facing task names and controls, projected independently of provider execution and settlement."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import and_, case, exists, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from server.xingjing_assets_persistence.repository import AssetRow
from server.xingjing_generation import GenerationTask
from server.xingjing_generation_persistence.repository import AuditRow, TaskRow, TaskScopeNotFound
from server.xingjing_identity_context import TrustedWorkspaceContext
from server.xingjing_model_control.runtime import ModelRouteReservationRow
from server.xingjing_storyboard_persistence.repository import StoryboardRow

from .native_image.models import NativeImageExecutionRow

STOP_WAITING = "generation.waiting_stopped"
TERMINAL = ("succeeded", "cancelled", "failed", "timeout")
RESTARTABLE = ("waiting_stopped", "failed", "timeout", "cancelled")
GROUPS = {
    "working": ("queued", "running", "retrying", "cancelling", "publishing"),
    "attention": ("checking", "waiting_stopped"),
    "completed": ("succeeded",),
    "ended": ("cancelled", "failed", "timeout"),
}


def waiting_stopped():
    return exists(
        select(AuditRow.audit_id).where(
            AuditRow.workspace_id == TaskRow.workspace_id,
            AuditRow.project_id == TaskRow.project_id,
            AuditRow.task_id == TaskRow.task_id,
            AuditRow.payload["action"].as_string() == STOP_WAITING,
        )
    ).correlate(TaskRow)


def _records(context: TrustedWorkspaceContext, project: str):
    native = NativeImageExecutionRow
    route = ModelRouteReservationRow
    dispatched = and_(route.kind == "gateway", route.dispatch_started_at.is_not(None))
    state = case(
        (TaskRow.status.in_(TERMINAL), TaskRow.status),
        (native.status == "result_ready", "publishing"),
        (waiting_stopped(), "waiting_stopped"),
        (
            or_(
                native.status == "unknown",
                and_(dispatched, TaskRow.status == "queued"),
                and_(
                    dispatched,
                    TaskRow.status == "running",
                    TaskRow.snapshot["timeout_at"].as_string() < datetime.now(UTC).isoformat(),
                ),
            ),
            "checking",
        ),
        else_=TaskRow.status,
    ).label("creator_state")
    query = select(TaskRow.snapshot, state, native.status).where(
        TaskRow.workspace_id == context.workspace_id, TaskRow.project_id == project
    )
    for model in (native, route):
        query = query.outerjoin(
            model,
            and_(
                model.workspace_id == TaskRow.workspace_id,
                model.project_id == TaskRow.project_id,
                model.task_id == TaskRow.task_id,
                model.tenant_id == context.tenant_id,
            ),
        )
    return query, state


def _action(task: GenerationTask, state: str, native: str | None, gateway_available: bool) -> str | None:
    if state in TERMINAL or state in {"waiting_stopped", "publishing"}:
        return None
    if state == "checking" or state == "cancelling":
        return "stop_waiting"
    if state in {"queued", "retrying"} or (not native and task.provider_job_id and gateway_available):
        return "cancel"
    return "stop_waiting"


@dataclass
class _ShotSubject:
    episode_id: str
    number: str
    task_ids: set[str]


def _shot_key(task: GenerationTask) -> tuple[str, str] | None:
    params = task.request.parameters
    board_id, shot_id = params.get("storyboard_id"), params.get("shot_id")
    return (board_id, shot_id) if isinstance(board_id, str) and isinstance(shot_id, str) else None


def has_storyboard_trace(task: GenerationTask) -> bool:
    # The generation submit endpoint reserves this trace for the storyboard route.
    return _shot_key(task) is not None and isinstance(task.request.parameters.get("storyboard_creative_trace"), dict)


class CreatorQueue:
    def __init__(self, sessions: async_sessionmaker[AsyncSession], *, gateway_available: bool):
        self.sessions = sessions
        self.gateway_available = gateway_available

    async def asset_images(self, context: TrustedWorkspaceContext, project: str, ids: list[str]) -> dict[str, dict]:
        if not ids:
            return {}
        query, state = _records(context, project)
        request = TaskRow.snapshot["request"]
        params = request["parameters"]
        owner = params["asset_id"].as_string()
        capability = request["capability"].as_string()
        rank = func.row_number().over(
            partition_by=(owner, capability), order_by=(TaskRow.created_at.desc(), TaskRow.task_id.desc())
        )
        ranked = (
            query.with_only_columns(
                owner.label("owner"),
                capability.label("kind"),
                state,
                TaskRow.task_id.label("task"),
                TaskRow.updated_at,
                params["source_version_id"].as_string().label("source"),
                params["art_direction_hash"].as_string().label("style_hash"),
                TaskRow.snapshot["output_asset_ids"].label("outputs"),
                rank.label("rank"),
            )
            .where(
                owner.in_(ids),
                or_(
                    capability.in_(("character_turnaround", "character_expressions")),
                    and_(capability == "image_generation", params["asset_operation"].as_string() == "reference_image"),
                ),
            )
            .subquery()
        )
        result: dict[str, dict] = {}
        async with self.sessions() as session:
            for row in await session.execute(select(ranked).where(ranked.c.rank == 1)):
                phase = {
                    "image_generation": "reference",
                    "character_turnaround": "turnaround",
                    "character_expressions": "expression",
                }[row.kind]
                result.setdefault(row.owner, {})[phase] = {
                    "state": row.creator_state,
                    "updatedAt": row.updated_at.replace(tzinfo=row.updated_at.tzinfo or UTC).isoformat(),
                    "taskId": row.task,
                    "source": row.source,
                    "styleHash": row.style_hash,
                    "outputId": row.outputs[0] if row.outputs else None,
                    "outputIds": list(row.outputs or []),
                }
        return result

    async def can_restart(self, context: TrustedWorkspaceContext, project: str, task_id: str) -> bool:
        query, state = _records(context, project)
        async with self.sessions() as session:
            return await session.scalar(query.with_only_columns(state).where(TaskRow.task_id == task_id)) in RESTARTABLE

    async def has_storyboard_binding(
        self, context: TrustedWorkspaceContext, project: str, task: GenerationTask
    ) -> bool:
        key = _shot_key(task)
        if key is None:
            return False
        async with self.sessions() as session:
            subjects = await self._shot_subjects(session, context, project, [task])
        subject = subjects.get(key)
        return subject is not None and task.task_id in subject.task_ids

    async def read(
        self,
        context: TrustedWorkspaceContext,
        project: str,
        *,
        task_id: str | None = None,
        group: str | None = None,
        media: str | None = None,
        status: str | None = None,
        capability: str | None = None,
        offset: int = 0,
        limit: int = 50,
    ):
        query, state = _records(context, project)
        if task_id:
            query = query.where(TaskRow.task_id == task_id)
        if group:
            query = query.where(state.in_(GROUPS[group]))
        if status:
            query = query.where(TaskRow.status == status)
        request = TaskRow.snapshot["request"]
        if media:
            query = query.where(request["media_type"].as_string() == media)
        if capability:
            query = query.where(request["capability"].as_string() == capability)
        async with self.sessions() as session:
            total = await session.scalar(select(func.count()).select_from(query.subquery())) if not task_id else 1
            rows = (
                await session.execute(
                    query.order_by(TaskRow.created_at.desc(), TaskRow.task_id.desc()).offset(offset).limit(limit)
                )
            ).all()
            tasks = [GenerationTask.model_validate(row[0]) for row in rows]
            assets = await self._asset_subjects(session, context, project, tasks)
            shots = await self._shot_subjects(session, context, project, tasks)
        results = []
        for task, (_, stage, native_state) in zip(tasks, rows, strict=True):
            params = task.request.parameters
            asset = assets.get(str(params.get("asset_id")))
            shot_key = _shot_key(task)
            shot = shots.get(shot_key) if shot_key else None
            storyboard_task = has_storyboard_trace(task) or (shot is not None and task.task_id in shot.task_ids)
            visible_shot = shot if "shot.view" in context.permissions else None
            kind = "generation"
            if params.get("asset_operation") == "reference_image":
                kind = "reference"
            elif task.request.capability in {"character_turnaround", "character_expressions"}:
                kind = task.request.capability
            elif params.get("shot_id"):
                kind = "shot"
            can_manage = "generation.manage" in context.permissions
            payload = task.creator_payload()
            payload["creator"] = {
                "kind": kind,
                "state": stage,
                "action": _action(task, stage, native_state, self.gateway_available) if can_manage else None,
                "canRetry": can_manage and stage in RESTARTABLE and not storyboard_task,
                "canChooseResult": can_manage and stage == "succeeded",
                "subject": asset[0] if asset else None,
                "assetKind": asset[1] if asset else None,
                "sourceAssetId": params.get("asset_id") if asset else None,
                "episode": int(visible_shot.episode_id)
                if visible_shot and visible_shot.episode_id.isdecimal()
                else None,
                "shot": visible_shot.number if visible_shot else None,
                **(
                    {
                        "sourceShot": {
                            "boardId": shot_key[0],
                            "shotId": shot_key[1],
                            "episodeId": visible_shot.episode_id,
                        }
                    }
                    if storyboard_task and shot_key and visible_shot
                    else {}
                ),
            }
            results.append(payload)
        return results, total or 0

    @staticmethod
    async def _asset_subjects(
        session: AsyncSession, context: TrustedWorkspaceContext, project: str, tasks: list[GenerationTask]
    ):
        params = [task.request.parameters for task in tasks]
        assets: dict[str, tuple[str, str]] = {}
        ids = {value for p in params if isinstance(value := p.get("asset_id"), str)}
        if ids and "asset.view" in context.permissions:
            rows = await session.execute(
                select(AssetRow.asset_id, AssetRow.name, AssetRow.kind).where(
                    AssetRow.tenant_id == context.tenant_id,
                    AssetRow.workspace_id == context.workspace_id,
                    AssetRow.owner_project_id == project,
                    AssetRow.asset_id.in_(ids),
                )
            )
            assets = {asset_id: (name, kind) for asset_id, name, kind in rows}
        return assets

    @staticmethod
    async def _shot_subjects(
        session: AsyncSession, context: TrustedWorkspaceContext, project: str, tasks: list[GenerationTask]
    ) -> dict[tuple[str, str], _ShotSubject]:
        sources = [(task, key) for task in tasks if (key := _shot_key(task)) is not None]
        if not sources:
            return {}
        keys = {key for _, key in sources}
        legacy = {key for task, key in sources if not has_storyboard_trace(task)}
        query = select(StoryboardRow.storyboard_id, StoryboardRow.episode_id, StoryboardRow.payload["shots"])
        # The current rows suffice for tasks carrying the server-generated trace.
        if legacy:
            query = query.add_columns(StoryboardRow.payload["versions"])
        rows = await session.execute(
            query.where(
                StoryboardRow.tenant_id == context.tenant_id,
                StoryboardRow.workspace_id == context.workspace_id,
                StoryboardRow.project_id == project,
                StoryboardRow.storyboard_id.in_({board for board, _ in keys}),
            )
        )
        subjects: dict[tuple[str, str], _ShotSubject] = {}
        for board, episode, items, *history in rows:
            for item in items if isinstance(items, list) else ():
                if not isinstance(item, dict) or not isinstance(number := item.get("shot_number"), str):
                    continue
                if isinstance(shot_id := item.get("shot_id"), str) and (board, shot_id) in keys:
                    task_id = item.get("generation_task_id")
                    subjects[(board, shot_id)] = _ShotSubject(
                        episode, number, {task_id} if isinstance(task_id, str) else set()
                    )
                    subjects[(board, shot_id)].task_ids.update(
                        task for task in item.get("imported_media_task_ids", []) if isinstance(task, str)
                    )
            versions = history[0] if history else None
            for version in versions if isinstance(versions, list) else ():
                if not isinstance(version, dict) or version.get("action") != "storyboard.shot_generation_requested":
                    continue
                snapshots = version.get("shots")
                for item in snapshots if isinstance(snapshots, list) else ():
                    if (
                        isinstance(item, dict)
                        and isinstance(shot_id := item.get("shot_id"), str)
                        and (board, shot_id) in legacy
                    ):
                        subject = subjects.get((board, shot_id))
                        if subject and isinstance(task_id := item.get("generation_task_id"), str):
                            subject.task_ids.add(task_id)
        return subjects

    async def stop_waiting(self, context: TrustedWorkspaceContext, project: str, task_id: str, expected_version: int):
        # The task stays available to callbacks and financial reconciliation. Do not bump its execution version.
        async with self.sessions.begin() as session:
            row = await session.get(TaskRow, (context.workspace_id, project, task_id), with_for_update=True)
            if row is None:
                raise TaskScopeNotFound()
            task = GenerationTask.model_validate(row.snapshot)
            key = str(uuid5(NAMESPACE_URL, f"generation/wait/{context.workspace_id}/{project}/{task_id}"))
            if await session.get(AuditRow, key) is not None:
                return task
            query, _ = _records(context, project)
            _, stage, native = (await session.execute(query.where(TaskRow.task_id == task_id))).one()
            if (
                task.version != expected_version
                or _action(task, stage, native, self.gateway_available) != "stop_waiting"
            ):
                raise ValueError("GENERATION_TASK_VERSION_CONFLICT")
            marker = AuditRow(
                audit_id=key,
                workspace_id=context.workspace_id,
                project_id=project,
                task_id=task_id,
                request_id=context.request_id or key,
                occurred_at=datetime.now(UTC),
                payload={
                    "action": STOP_WAITING,
                    "actor_id": context.actor_id,
                    "result": "review_requested",
                    "before": {"status": stage},
                    "after": {"waitingStopped": True},
                },
            )
            try:
                async with session.begin_nested():
                    session.add(marker)
                    await session.flush()
            except IntegrityError:
                if await session.get(AuditRow, key) is None:
                    raise
            return task
