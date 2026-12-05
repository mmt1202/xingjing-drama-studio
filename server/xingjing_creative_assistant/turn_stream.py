"""A connection reads the public reply. Only the process that creates its record calls the model."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import case, select, update
from sqlalchemy.exc import IntegrityError

from lib.db import async_session_factory
from server.xingjing_ai.service import digest

from .conversation import read_conversation
from .models import ConversationRow, CreativeTurnRow, TurnInput
from .types import CreativeError

logger = logging.getLogger(__name__)
_writers: set[asyncio.Task[None]] = set()
_wake: dict[tuple[str, str], asyncio.Event] = {}
_lease = timedelta(minutes=4)
type TurnKey = tuple[str, str]
type Producer = Callable[[Callable[[str], Awaitable[None]], Callable[[str, dict[str, object]], None]], Awaitable[dict]]


def _view(row: CreativeTurnRow) -> dict[str, Any]:
    state = {name: value for name, value in row.state.items() if name != "appliedDigest"}
    return {**state, "id": row.turn_id, "status": row.status, "sequence": row.revision}


async def read_turn(key: TurnKey) -> dict[str, Any]:
    async with async_session_factory() as session, session.begin():
        row = await session.get(CreativeTurnRow, key)
        if row is None:
            raise CreativeError("CREATIVE_TURN_NOT_FOUND", 404)
        if row.status in {"running", "stopping"} and row.updated_at.replace(tzinfo=UTC) < datetime.now(UTC) - _lease:
            record = await session.get(ConversationRow, key[0])
            completed = record is not None and any(item["user"]["id"] == key[1] for item in record.exchanges)
            state = row.state if completed else {**row.state, "code": "CREATIVE_REPLY_INTERRUPTED", "httpStatus": 503}
            changed = await session.scalar(
                update(CreativeTurnRow)
                .where(
                    CreativeTurnRow.scope_id == key[0],
                    CreativeTurnRow.turn_id == key[1],
                    CreativeTurnRow.revision == row.revision,
                    CreativeTurnRow.status == row.status,
                )
                .values(status="done" if completed else "failed", state=state, revision=row.revision + 1)
                .returning(CreativeTurnRow.turn_id)
            )
            if changed is None:
                await session.refresh(row)
        return _view(row)


async def latest_turn(scope: str, revision: int) -> dict[str, Any] | None:
    async with async_session_factory() as session:
        last = await session.scalar(
            select(CreativeTurnRow)
            .where(
                CreativeTurnRow.scope_id == scope,
                CreativeTurnRow.state["baseRevision"].as_integer() == revision,
                CreativeTurnRow.status != "done",
            )
            .order_by(
                case((CreativeTurnRow.status.in_(("running", "stopping")), 0), else_=1),
                CreativeTurnRow.created_at.desc(),
            )
            .limit(1)
        )
        if last is None:
            return None
        key = (scope, last.turn_id)
    return await read_turn(key)


async def start(scope: str, turn: TurnInput, references: list[dict], produce: Producer) -> None:
    key = (scope, turn.clientTurnId)
    fingerprint = digest(turn.model_dump(exclude={"expectedRevision"}))
    now = datetime.now(UTC)
    state: dict[str, Any] = {
        "message": turn.message,
        "references": references,
        "reply": "",
        "approach": "",
        "steps": [],
        "baseRevision": turn.expectedRevision,
        "startedAt": int(now.timestamp() * 1000),
        "modelAccepted": False,
        "aiOptions": turn.aiOptions or {},
        "action": turn.action,
        **({"briefMode": turn.context["briefMode"]} if "briefMode" in turn.context else {}),
    }
    try:
        async with async_session_factory() as session, session.begin():
            session.add(
                CreativeTurnRow(
                    scope_id=scope,
                    turn_id=turn.clientTurnId,
                    fingerprint=fingerprint,
                    status="running",
                    revision=0,
                    state=state,
                    created_at=now,
                    updated_at=now,
                )
            )
    except IntegrityError:
        async with async_session_factory() as session:
            existing = await session.get(CreativeTurnRow, key)
            if existing is None or existing.fingerprint != fingerprint:
                raise CreativeError("CREATIVE_TURN_CONFLICT", 409) from None
        return
    _wake[key] = asyncio.Event()
    task = asyncio.create_task(_run(key, state, produce))
    _writers.add(task)
    task.add_done_callback(_writers.discard)


async def stop(key: TurnKey) -> None:
    async with async_session_factory() as session, session.begin():
        await session.execute(
            update(CreativeTurnRow)
            .where(
                CreativeTurnRow.scope_id == key[0],
                CreativeTurnRow.turn_id == key[1],
                CreativeTurnRow.status == "running",
            )
            .values(status="stopping", revision=CreativeTurnRow.revision + 1)
        )
    await read_turn(key)


async def applied_result(key: TurnKey, replacement: str) -> dict | None:
    async with async_session_factory() as session:
        row = await session.get(CreativeTurnRow, key)
        if row and row.state.get("appliedDigest"):
            if row.state["appliedDigest"] != digest(replacement):
                raise CreativeError("CREATIVE_TURN_CONFLICT", 409)
            return row.state["applied"]
    return None


async def remember_applied(key: TurnKey, replacement: str, applied: dict) -> None:
    async with async_session_factory() as session, session.begin():
        row = await session.get(CreativeTurnRow, key, with_for_update=True)
        if row is None or row.status != "done":
            raise CreativeError("CREATIVE_TURN_CONFLICT", 409)
        row.state = {**row.state, "appliedDigest": digest(replacement), "applied": applied}


async def _run(key: TurnKey, state: dict[str, Any], produce: Producer) -> None:
    changes = asyncio.Event()
    signal = _wake[key]

    async def delta(text: str) -> None:
        state["reply"] += text
        changes.set()

    def update_public(name: str, payload: dict[str, object]) -> None:
        if name == "approach" and isinstance(payload.get("text"), str):
            state["approach"] = payload["text"]
        elif name == "accepted":
            state["modelAccepted"] = True
            if isinstance(payload.get("aiOptions"), dict):
                state["aiOptions"] = payload["aiOptions"]
            if isinstance(payload.get("resolvedOptions"), dict):
                state["resolvedOptions"] = payload["resolvedOptions"]
        elif name == "activity":
            steps = state["steps"]
            if steps and steps[-1]["stage"] == payload.get("stage") == "planning":
                steps[-1] = payload
            elif not steps or steps[-1] != payload:
                steps.append(payload)
        changes.set()

    async def persist(status: str, allowed: tuple[str, ...]) -> bool:
        async with async_session_factory() as session, session.begin():
            updated = await session.scalar(
                update(CreativeTurnRow)
                .where(
                    CreativeTurnRow.scope_id == key[0],
                    CreativeTurnRow.turn_id == key[1],
                    CreativeTurnRow.status.in_(allowed),
                )
                .values(status=status, state=state, revision=CreativeTurnRow.revision + 1, updated_at=datetime.now(UTC))
                .returning(CreativeTurnRow.turn_id)
            )
        signal.set()
        return updated is not None

    worker = asyncio.ensure_future(produce(delta, update_public))
    worker.add_done_callback(lambda _: changes.set())
    last_write = asyncio.get_running_loop().time()
    status = "done"
    try:
        while not worker.done():
            try:
                await asyncio.wait_for(changes.wait(), timeout=1)
            except TimeoutError:
                pass
            if worker.done():
                break
            current = asyncio.get_running_loop().time()
            if changes.is_set() or current - last_write >= 10:
                changes.clear()
                running = await persist("running", ("running",))
                last_write = current
            else:
                running = (await read_turn(key))["status"] == "running"
            if not running:
                worker.cancel()
            else:
                await asyncio.sleep(0.08)
        await worker
    except asyncio.CancelledError:
        status = "stopped" if (await read_turn(key))["status"] == "stopping" else "failed"
        if status == "failed":
            state.update(code="CREATIVE_REPLY_INTERRUPTED", httpStatus=503)
    except CreativeError as error:
        state.update(code=error.code, httpStatus=error.status)
        status = "failed"
    except Exception:
        logger.exception("Creative turn %s failed", key[1])
        state.update(code="CREATIVE_SERVICE_UNAVAILABLE", httpStatus=503)
        status = "failed"
    finally:
        if not worker.done():
            worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        try:
            await persist(status, ("running", "stopping"))
        finally:
            _wake.pop(key, None)


def _event(name: str, data: dict[str, Any]) -> str:
    return f"event: {name}\ndata: {json.dumps(data, ensure_ascii=True, separators=(',', ':'))}\n\n"


async def frames(key: TurnKey) -> AsyncIterator[str]:
    sequence = -1
    previous = ""
    previous_approach = ""
    sent_steps: list[dict] = []
    yield ": connected\n\n"
    while True:
        signal = _wake.get(key)
        if signal:
            signal.clear()
        state = await read_turn(key)
        if state["sequence"] != sequence:
            sequence = state["sequence"]
            yield _event("snapshot", state)
            # Older clients read incremental fields. Every increment comes from a recorded public model response.
            reply, approach, steps = state["reply"], state["approach"], state["steps"]
            if reply and reply.startswith(previous) and len(reply) > len(previous):
                yield _event("delta", {"text": reply[len(previous) :]})
            if approach and approach != previous_approach:
                yield _event("approach", {"text": approach})
            for index, step in enumerate(steps):
                if index >= len(sent_steps) or step != sent_steps[index]:
                    yield _event("activity", step)
            previous, previous_approach, sent_steps = reply, approach, steps
        if state["status"] == "done":
            conversation = await read_conversation(key[0])
            if conversation["messages"] and conversation["messages"][-1]["id"] != f"reply-{key[1]}":
                conversation["proposal"] = None
            yield _event("done", {"data": conversation})
            return
        if state["status"] in {"failed", "stopped"}:
            yield _event(
                "error",
                {
                    "code": state.get("code", "CREATIVE_REPLY_STOPPED"),
                    "status": state.get("httpStatus", 409),
                    "turnId": key[1],
                },
            )
            return
        if signal:
            try:
                await asyncio.wait_for(signal.wait(), timeout=12)
            except TimeoutError:
                yield ": keep-alive\n\n"
        else:
            await asyncio.sleep(0.5)
