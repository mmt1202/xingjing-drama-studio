"""Optional application-owned AI policy, scoped to one execution."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from typing import Any

Resolver = Callable[..., Awaitable[dict[str, Any] | None]]
Recorder = Callable[..., Awaitable[None]]
resolve_execution: Resolver | None = None
record_execution: Recorder | None = None
request_options: ContextVar[dict[str, Any]] = ContextVar("ai_request_options", default={})
authorized_assistant_project: ContextVar[str | None] = ContextVar("authorized_assistant_project", default=None)
SEARCH_LIMITS = {
    "light": {"rounds": 1, "queries": 1, "results": 3, "fetches": 0},
    "standard": {"rounds": 2, "queries": 3, "results": 5, "fetches": 3},
    "deep": {"rounds": 3, "queries": 6, "results": 8, "fetches": 6},
}


def configure(resolver: Resolver, recorder: Recorder) -> None:
    global resolve_execution, record_execution
    resolve_execution, record_execution = resolver, recorder


def options_for(task_kind: str) -> dict[str, Any]:
    options = request_options.get()
    return dict(options.get(task_kind, {}))
