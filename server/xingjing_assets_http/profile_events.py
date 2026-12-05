"""Publish creator-facing portions of a draft while its durable operation runs."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable

from fastapi.responses import StreamingResponse
from pydantic_core import from_json
from sqlalchemy.exc import SQLAlchemyError

from lib.text_utils import strip_json_code_fences

type DraftEventSink = Callable[[str, dict[str, object]], None]
logger = logging.getLogger(__name__)


class DraftCheckpoint:
    def __init__(self, emit: DraftEventSink | None, save: Callable[[list[dict]], None]) -> None:
        self._emit = emit
        self._save = save
        self._events: dict[tuple, dict] = {}
        self._revision = 0
        self._saved = 0
        self._finished = asyncio.Event()
        self._watcher = asyncio.create_task(self._watch())

    def emit(self, name: str, data: dict[str, object]) -> None:
        if self._emit is not None:
            self._emit(name, data)
        detail = data.get("detail") if data.get("stage") in {"search", "read"} else None
        self._events[name, data.get("stage") or data.get("key"), detail] = {"name": name, "data": data}
        self._revision += 1

    async def finish(self) -> None:
        self._finished.set()
        await asyncio.shield(self._watcher)

    async def _watch(self) -> None:
        last = asyncio.get_running_loop().time()
        while not self._finished.is_set() or self._revision != self._saved:
            try:
                await asyncio.wait_for(self._finished.wait(), timeout=0.4)
            except TimeoutError:
                pass
            current = asyncio.get_running_loop().time()
            if self._revision != self._saved or current - last >= 12:
                revision = self._revision
                try:
                    await asyncio.to_thread(self._save, list(self._events.values()))
                except SQLAlchemyError as error:
                    logger.warning("Asset draft checkpoint unavailable (%s)", type(error).__name__)
                    if self._finished.is_set():
                        return
                else:
                    self._saved = revision
                last = current


def accepts_profile_events(accept: str) -> bool:
    for item in accept.lower().split(","):
        media, *parameters = (part.strip() for part in item.split(";"))
        if media == "text/event-stream":
            quality = next((part[2:] for part in parameters if part.startswith("q=")), "1")
            try:
                if 0 < float(quality) <= 1:
                    return True
            except ValueError:
                continue
    return False


class PartialDraft:
    def __init__(self, fields: tuple[str, ...], emit: DraftEventSink) -> None:
        self._fields = fields
        self._emit = emit
        self._parts: list[str] = []
        self._published: dict[str, str] = {}

    async def receive(self, chunk: str) -> None:
        self._parts.append(chunk)
        try:
            parsed = from_json(strip_json_code_fences("".join(self._parts)), allow_partial="trailing-strings")
        except ValueError:
            return
        if not isinstance(parsed, dict):
            return
        for key in self._fields:
            value = parsed.get(key)
            previous = self._published.get(key, "")
            if isinstance(value, str) and value.startswith(previous) and len(value) > len(previous):
                self._published[key] = value
                if key == "reply":
                    self._emit("reply", {"text": value})
                else:
                    self._emit("field", {"key": key, "text": value})


_active_drafts: set[asyncio.Task[None]] = set()


def profile_event_response(
    draft: Callable[[DraftEventSink], Awaitable[dict[str, object]]],
    request_id: str,
    result_key: str,
    public_error: Callable[[Exception], tuple[str, int]],
) -> StreamingResponse:
    # Cumulative text replaces any unsent update for the same field, so a slow or
    # disconnected reader cannot block the paid operation or grow its buffer.
    pending: dict[tuple[str, object, object], tuple[str, dict[str, object]]] = {}
    changed = asyncio.Event()
    connected = True

    def emit(name: str, data: dict[str, object]) -> None:
        if connected:
            detail_key = data.get("detail") if data.get("stage") in ("search", "read") else None
            pending[name, data.get("stage") or data.get("key"), detail_key] = (name, data)
            changed.set()

    async def produce() -> None:
        try:
            result = await draft(emit)
        except asyncio.CancelledError:
            emit("error", {"code": "ASSET_PROFILE_UNAVAILABLE", "status": 503})
            raise
        except Exception as error:
            code, status = public_error(error)
            emit("error", {"code": code, "status": status})
        else:
            emit("done", {"data": {result_key: result}, "meta": {"requestId": request_id}})

    producer = asyncio.create_task(produce())
    _active_drafts.add(producer)
    producer.add_done_callback(_active_drafts.discard)

    async def frames() -> AsyncIterator[str]:
        nonlocal connected
        try:
            yield ": connected\n\n"
            while True:
                try:
                    await asyncio.wait_for(changed.wait(), timeout=15)
                except TimeoutError:
                    yield ": keep-alive\n\n"
                    continue
                updates = list(pending.values())
                pending.clear()
                changed.clear()
                for name, data in updates:
                    yield f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
                    if name in {"done", "error"}:
                        return
        finally:
            connected = False
            pending.clear()

    return StreamingResponse(
        frames(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no", "X-Request-Id": request_id},
    )
