"""TextGenerator — 文本生成 + 记账包装层。

类似 MediaGenerator，组合 TextBackend + Ledger，
调用方无需关心记账细节。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import replace
from time import monotonic
from typing import TYPE_CHECKING

from lib import ai_runtime
from lib.ledger import Ledger
from lib.providers import require_provider_pair
from lib.text_backends.base import (
    DEFAULT_MAX_OUTPUT_TOKENS,
    StreamingTextBackend,
    TextGenerationRequest,
    TextGenerationResult,
    TextTaskType,
)
from lib.text_backends.factory import create_text_backend_for_task

if TYPE_CHECKING:
    from lib.text_backends.base import TextBackend

logger = logging.getLogger(__name__)

DRAFT_TIMEOUT_SECONDS = 600


def draft_output_limit(execution: dict | None, *, plain_limit: int) -> int:
    """Reasoning and the visible structured draft share the provider's output allowance."""
    if execution and execution.get("config", {}).get("thinking") == "on":
        return DEFAULT_MAX_OUTPUT_TOKENS
    return plain_limit


class TextGenerator:
    """组合 TextBackend + Ledger，统一封装文本生成 + 记账。"""

    def __init__(self, backend: TextBackend, ledger: Ledger, provider_id: str):
        require_provider_pair("text", backend, provider_id)
        self.backend = backend
        self.ledger = ledger
        self._provider_id = provider_id
        self.ai_execution: dict | None = None

    @property
    def model(self) -> str:
        """当前 backend 的模型名称。"""
        return self.backend.model

    @classmethod
    async def create(
        cls,
        task_type: TextTaskType,
        project_name: str | None = None,
        *,
        read_only: bool = False,
        ai_execution: dict | None = None,
    ) -> TextGenerator:
        """工厂方法：根据任务类型创建对应的 backend + ledger。"""
        if ai_execution is None and ai_runtime.resolve_execution is not None:
            ai_execution = await ai_runtime.resolve_execution(str(task_type), project_name, preview=read_only)
        selection = None
        if ai_execution is not None:
            model = ai_execution["model"]
            selection = (model["provider"], model["model"])
        backend, provider_id = (
            await create_text_backend_for_task(
                task_type,
                project_name,
                read_only=read_only,
                selection=selection,
            )
            if selection
            else (
                await create_text_backend_for_task(task_type, project_name, read_only=True)
                if read_only
                else await create_text_backend_for_task(task_type, project_name)
            )
        )
        if selection and backend.model != selection[1]:
            raise ValueError("AI_MODEL_UNAVAILABLE")
        generator = cls(backend, Ledger(), provider_id)
        generator.ai_execution = ai_execution
        return generator

    async def generate(
        self,
        request: TextGenerationRequest,
        project_name: str | None = None,
        *,
        on_chunk: Callable[[str], Awaitable[None]] | None = None,
        on_request: Callable[[TextGenerationRequest], None] | None = None,
    ) -> TextGenerationResult:
        """生成文本并自动记录用量。"""
        if self.ai_execution is not None:
            config = self.ai_execution["config"]
            request = replace(
                request,
                thinking=config["thinking"],
                reasoning_effort=config["effort"],
                search_mode=config["search"],
                search_strength=config["searchStrength"],
            )
        started = monotonic()
        async with self.ledger.record(
            project_name=project_name or "",
            call_type="text",
            model=self.backend.model,
            prompt=request.prompt[:500],
            provider=self._provider_id,
        ) as call:
            try:
                if (on_chunk is not None or on_request is not None) and isinstance(self.backend, StreamingTextBackend):
                    result = await self.backend.generate_stream(request, on_chunk, on_request=on_request)
                else:
                    if on_chunk is not None:
                        request.report_activity("finalOnly")
                    if on_request is not None:
                        on_request(request)
                    result = await self.backend.generate(request)
            except Exception as error:
                if self.ai_execution and ai_runtime.record_execution:
                    await ai_runtime.record_execution(
                        self.ai_execution,
                        status="failed",
                        call={
                            "latencyMs": round((monotonic() - started) * 1000),
                            "status": "failed",
                            "search": getattr(error, "evidence", None),
                        },
                    )
                raise
            call.success(result)
            if self.ai_execution and ai_runtime.record_execution:
                await ai_runtime.record_execution(
                    self.ai_execution,
                    call={
                        "provider": result.provider,
                        "model": result.model,
                        "status": "succeeded",
                        "inputTokens": result.input_tokens,
                        "outputTokens": result.output_tokens,
                        "reasoningTokens": result.reasoning_tokens,
                        "search": result.search_evidence,
                        "latencyMs": round((monotonic() - started) * 1000),
                    },
                )
            return result
