"""OpenAITextBackend — OpenAI 文本生成后端。"""

from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import Any
from urllib.parse import urlsplit

from openai import AsyncOpenAI, AsyncStream, BadRequestError
from openai.types.chat import ChatCompletionChunk

from lib.config.text_models import text_model_controls
from lib.config.url_utils import is_official_openai_base_url
from lib.logging_utils import format_kwargs_for_log
from lib.openai_shared import OPENAI_RETRYABLE_ERRORS, create_openai_client
from lib.providers import PROVIDER_OPENAI
from lib.retry import with_retry_async
from lib.text_backends.base import (
    TextCapability,
    TextGenerationRequest,
    TextGenerationResult,
    TokenParam,
    check_truncation,
    merge_billed_tokens,
    resolve_schema,
    structured_fallback_reason,
    truncate_for_log,
)
from lib.text_backends.deepseek_search import research, thinking_kwargs
from lib.text_backends.openai_responses import generate_response

logger = logging.getLogger(__name__)

DEFAULT_MODEL = "gpt-5.4-mini"


class OpenAITextBackend:
    """OpenAI 文本生成后端，支持 Chat Completions API。"""

    def __init__(
        self,
        *,
        api_key: str | None = None,
        model: str | None = None,
        base_url: str | None = None,
        provider_name: str = PROVIDER_OPENAI,
    ):
        # 禁用 SDK 内置重试，由本层 generate() 统一管理重试策略
        self._client = create_openai_client(api_key=api_key, base_url=base_url, max_retries=0)
        self._model = model or DEFAULT_MODEL
        self._text_controls = text_model_controls(base_url, self._model)
        self._deepseek_api = urlsplit((base_url or "").strip()).hostname == "api.deepseek.com"
        # 复用 OpenAI 兼容协议的 provider（如 dashscope）须用真实 provider 记账，
        # 否则计费查表会命中 OpenAI 的 USD 费率而非自身定价。
        self._provider_name = provider_name
        # 官方端点已弃用 max_tokens（推理模型直接拒绝），用 max_completion_tokens；
        # 第三方兼容端点（自定义供应商、dashscope 等）不保证支持新参数，保守沿用 max_tokens
        self._max_tokens_param: TokenParam = (
            "max_completion_tokens" if is_official_openai_base_url(base_url) else "max_tokens"
        )
        self._capabilities: set[TextCapability] = {
            TextCapability.TEXT_GENERATION,
            TextCapability.STRUCTURED_OUTPUT,
            TextCapability.VISION,
        }
        self._research_context: tuple[str, dict] | None = None

    @property
    def name(self) -> str:
        return self._provider_name

    @property
    def model(self) -> str:
        return self._model

    @property
    def capabilities(self) -> set[TextCapability]:
        return self._capabilities

    async def _with_research(self, request: TextGenerationRequest) -> tuple[TextGenerationRequest, dict | None]:
        if request.thinking is not None and not self._deepseek_api and request.thinking != "off":
            raise ValueError("AI_THINKING_UNSUPPORTED")
        evidence = None
        if request.search_mode != "off":
            if not self._deepseek_api:
                raise ValueError("AI_SEARCH_UNSUPPORTED")
            reused = self._research_context is not None
            if self._research_context is None:
                self._research_context = await research(self._client, self._model, request)
            context, evidence = self._research_context
            request = replace(request, system_prompt=(request.system_prompt or "") + context)
            if reused:
                evidence = {
                    **evidence,
                    "reused": True,
                    "inputTokens": None,
                    "outputTokens": None,
                    "reasoningTokens": None,
                }
        return request, evidence

    async def generate(
        self, request: TextGenerationRequest, *, on_request: Callable[[TextGenerationRequest], None] | None = None
    ) -> TextGenerationResult:
        if self._uses_responses(request):
            return await self._generate_responses(request, on_request=on_request)
        request, evidence = await self._with_research(request)
        result = await self._generate_response(request, on_request=on_request)
        return self._add_research_usage(result, evidence)

    def _uses_responses(self, request: TextGenerationRequest) -> bool:
        return self._text_controls.search_engine == "openai" and (
            request.thinking is not None or request.search_mode != "off" or self._text_controls.thinking_required
        )

    async def _generate_responses(
        self,
        request: TextGenerationRequest,
        on_chunk: Callable[[str], Awaitable[None]] | None = None,
        *,
        on_request: Callable[[TextGenerationRequest], None] | None = None,
    ) -> TextGenerationResult:
        schema = _strict_stream_schema(resolve_schema(request.response_schema)) if request.response_schema else None
        if on_request is not None:
            on_request(replace(request, response_schema=schema))
        return await generate_response(
            self._client,
            self._model,
            self._provider_name,
            request,
            self._text_controls,
            _build_messages(request),
            schema,
            on_chunk,
        )

    @staticmethod
    def _add_research_usage(result: TextGenerationResult, evidence: dict | None) -> TextGenerationResult:
        if evidence is not None:
            result.input_tokens = merge_billed_tokens(result.input_tokens, evidence["inputTokens"])
            result.output_tokens = merge_billed_tokens(result.output_tokens, evidence["outputTokens"])
            result.reasoning_tokens = merge_billed_tokens(result.reasoning_tokens, evidence["reasoningTokens"])
            result.search_evidence = evidence
        return result

    def _structured_request(self, request: TextGenerationRequest, schema: dict | None) -> TextGenerationRequest:
        if self._deepseek_api and schema is not None:
            schema_text = json.dumps(schema, ensure_ascii=False, separators=(",", ":"))
            instruction = f"Return only JSON matching this schema:\n{schema_text}"
            return replace(request, system_prompt="\n\n".join(filter(None, (request.system_prompt, instruction))))
        return request

    async def _generate_response(
        self, request: TextGenerationRequest, *, on_request: Callable[[TextGenerationRequest], None] | None = None
    ) -> TextGenerationResult:
        """生成文本回复。

        本方法不带重试装饰器：瞬态错误重试分别在 :meth:`_generate_native` 与
        :func:`_instructor_fallback` 层完成。若把复验/降级也包进重试范围，降级尝试的
        失败会连带重放已成功的原生调用（重试叠乘），且降级异常消息含模型侧动态文本，
        可能误中重试判定的字符串模式。
        """
        schema = resolve_schema(request.response_schema) if request.response_schema else None
        request = self._structured_request(request, schema)
        if on_request is not None:
            on_request(request)
        messages = _build_messages(request)
        native = await self._generate_native(request, messages, schema)
        if native is None:
            # 原生 response_format 通道不兼容（schema 错误），结构化输出整体降级
            return await _instructor_fallback(
                self._client,
                self._model,
                request,
                messages,
                provider=self._provider_name,
                token_param=self._max_tokens_param,
                extra_kwargs=thinking_kwargs(request) if self._deepseek_api else {},
            )

        if request.response_schema:
            fallback_reason = structured_fallback_reason(native.text, request.response_schema)
            if fallback_reason:
                logger.warning(
                    "原生 response_format %s，降级到带校验的 Instructor 路径；模型原始输出：%s",
                    fallback_reason,
                    truncate_for_log(native.text),
                )
                result = await _instructor_fallback(
                    self._client,
                    self._model,
                    request,
                    messages,
                    provider=self._provider_name,
                    token_param=self._max_tokens_param,
                    extra_kwargs=thinking_kwargs(request) if self._deepseek_api else {},
                )
                # 这次原生 200 调用已被代理计费，把它的 token 并入降级结果。
                result.input_tokens = merge_billed_tokens(result.input_tokens, native.input_tokens)
                result.output_tokens = merge_billed_tokens(result.output_tokens, native.output_tokens)
                return result

        return native

    @with_retry_async(max_attempts=4, backoff_seconds=(2, 4, 8), retryable_errors=OPENAI_RETRYABLE_ERRORS)
    async def _generate_native(
        self, request: TextGenerationRequest, messages: list[dict], schema: dict | None
    ) -> TextGenerationResult | None:
        """单次原生调用：构造 kwargs、发请求、解析与截断告警，瞬态错误重试。

        schema 不兼容时返回 ``None``（降级信号）而不抛异常：代理可能把上游 schema 错误
        包装成 429 等状态码，若以异常形式穿过重试装饰器，会被字符串模式误判为瞬态错误
        白白重试。
        """
        kwargs = self._native_kwargs(request, messages, schema)
        logger.info("调用 %s 文本 SDK kwargs=%s", self.name, format_kwargs_for_log(kwargs))
        try:
            response = await self._client.chat.completions.create(**kwargs)
        except Exception as exc:
            if request.response_schema and _is_schema_error(exc):
                logger.warning(
                    "原生 response_format 失败 (%s)，降级到 Instructor 路径",
                    exc,
                )
                return None
            raise

        usage = response.usage
        choice = response.choices[0]
        return self._text_result(request, choice.message.content or "", getattr(choice, "finish_reason", None), usage)

    def _native_kwargs(self, request: TextGenerationRequest, messages: list[dict], schema: dict | None) -> dict:
        kwargs: dict = {"model": self._model, "messages": messages}
        if self._deepseek_api:
            kwargs.update(thinking_kwargs(request))
        if request.max_output_tokens is not None:
            kwargs[self._max_tokens_param] = request.max_output_tokens

        if schema is not None and self._deepseek_api:
            # DeepSeek accepts JSON Object mode for object roots. Other roots use the schema in the prompt.
            if schema.get("type") == "object":
                kwargs["response_format"] = {"type": "json_object"}
        elif schema is not None:
            kwargs["response_format"] = {
                "type": "json_schema",
                "json_schema": {
                    "name": "response",
                    "strict": True,
                    "schema": schema,
                },
            }

        return kwargs

    def _text_result(
        self, request: TextGenerationRequest, text: str, finish_reason: str | None, usage: Any
    ) -> TextGenerationResult:
        output_tokens = usage.completion_tokens if usage else None
        check_truncation(
            finish_reason,
            provider=self._provider_name,
            model=self._model,
            output_tokens=output_tokens,
            structured=bool(request.response_schema),
        )
        return TextGenerationResult(
            text=text,
            provider=self._provider_name,
            model=self._model,
            input_tokens=usage.prompt_tokens if usage else None,
            output_tokens=output_tokens,
            reasoning_tokens=getattr(getattr(usage, "completion_tokens_details", None), "reasoning_tokens", None),
        )

    @with_retry_async(max_attempts=4, backoff_seconds=(2, 4, 8), retryable_errors=OPENAI_RETRYABLE_ERRORS)
    async def _open_stream(self, kwargs: dict) -> AsyncStream[ChatCompletionChunk]:
        return await self._client.chat.completions.create(**kwargs, stream=True, stream_options={"include_usage": True})

    async def generate_stream(
        self,
        request: TextGenerationRequest,
        on_chunk: Callable[[str], Awaitable[None]] | None,
        *,
        on_request: Callable[[TextGenerationRequest], None] | None = None,
    ) -> TextGenerationResult:
        if on_chunk is None:
            return await self.generate(request, on_request=on_request)
        if self._uses_responses(request):
            return await self._generate_responses(request, on_chunk, on_request=on_request)
        request, evidence = await self._with_research(request)
        schema = resolve_schema(request.response_schema) if request.response_schema else None
        effective = self._structured_request(request, schema)
        if schema is not None and not self._deepseek_api:
            schema = _strict_stream_schema(schema)
        kwargs = self._native_kwargs(effective, _build_messages(effective), schema)
        request.report_activity("connecting")
        try:
            stream = await self._open_stream(kwargs)
        except BadRequestError as exc:
            # Some compatible endpoints do not accept streaming or streamed JSON.
            # The request was rejected before any streamed output, so the normal path can handle it.
            if not any(term in str(exc).lower() for term in ("stream", "schema", "response_format")):
                raise
            request.report_activity("finalOnly")
            result = await self._generate_response(request, on_request=on_request)
            return self._add_research_usage(result, evidence)

        if on_request is not None:
            on_request(replace(effective, response_schema=schema))
        parts: list[str] = []
        finish_reason = None
        usage = None
        thinking_announced = False
        async with stream:
            async for chunk in stream:
                usage = chunk.usage or usage
                if chunk.choices:
                    choice = chunk.choices[0]
                    finish_reason = choice.finish_reason or finish_reason
                    if not thinking_announced and not parts and getattr(choice.delta, "reasoning_content", None):
                        request.report_activity("thinking")
                        thinking_announced = True
                    if text := choice.delta.content:
                        parts.append(text)
                        await on_chunk(text)
        if finish_reason is None:
            raise ValueError("AI_STREAM_INCOMPLETE")
        result = self._text_result(effective, "".join(parts), finish_reason, usage)
        return self._add_research_usage(result, evidence)


def _strict_stream_schema(schema: dict) -> dict:
    """Chat Completions strict structured output requires closed objects and explicit required fields."""
    normalized: dict = {}
    for key, value in schema.items():
        if key == "default":
            continue
        if key == "properties" and isinstance(value, dict):
            value = {name: _strict_stream_schema(child) for name, child in value.items()}
        elif isinstance(value, dict):
            value = _strict_stream_schema(value)
        elif isinstance(value, list):
            value = [_strict_stream_schema(item) if isinstance(item, dict) else item for item in value]
        normalized[key] = value
    if normalized.get("type") == "object":
        normalized["additionalProperties"] = False
        normalized["required"] = list(normalized.get("properties", {}))
    return normalized


def _build_messages(request: TextGenerationRequest) -> list[dict]:
    """将 TextGenerationRequest 转为 OpenAI messages 格式。"""
    messages: list[dict] = []

    if request.system_prompt:
        messages.append({"role": "system", "content": request.system_prompt})

    # 构建 user message
    if request.images:
        from lib.image_backends.base import image_to_base64_data_uri

        content: list[dict] = []
        for img in request.images:
            if img.path:
                data_uri = image_to_base64_data_uri(img.path)
                content.append({"type": "image_url", "image_url": {"url": data_uri}})
            elif img.url:
                content.append({"type": "image_url", "image_url": {"url": img.url}})
        content.append({"type": "text", "text": request.prompt})
        messages.append({"role": "user", "content": content})
    else:
        messages.append({"role": "user", "content": request.prompt})

    return messages


_SCHEMA_ERROR_KEYWORDS = (
    "response_schema",
    "json_schema",
    "Unknown name",
    "Cannot find field",
    "Invalid JSON payload",
)


def _is_schema_error(exc: BaseException) -> bool:
    """判断异常是否为 JSON Schema 不兼容导致的错误。

    除了标准的 400 BadRequestError，一些 OpenAI 兼容代理（如 Gemini
    兼容端点）会将上游 schema 错误包装成其他状态码（如 429），
    因此也检查错误信息中是否包含 schema 相关关键字。
    """
    if isinstance(exc, BadRequestError):
        return True
    # 代理可能把上游 schema 错误包装成非 400 状态码
    error_str = str(exc)
    return any(kw in error_str for kw in _SCHEMA_ERROR_KEYWORDS)


@with_retry_async(max_attempts=4, backoff_seconds=(2, 4, 8), retryable_errors=OPENAI_RETRYABLE_ERRORS)
async def _instructor_fallback(
    client: AsyncOpenAI,
    model: str,
    request: TextGenerationRequest,
    messages: list[dict],
    *,
    provider: str = PROVIDER_OPENAI,
    token_param: TokenParam = "max_tokens",
    extra_kwargs: dict | None = None,
) -> TextGenerationResult:
    """Instructor 降级：当原生 response_format 不可用时的备选路径。

    instructor_fallback_async 自身不做瞬态重试，这里补一层与原生调用同配置的重试；
    范围仅覆盖降级自身，失败不会重放已成功的原生调用。
    """
    from lib.text_backends.instructor_support import instructor_fallback_async

    return await instructor_fallback_async(
        client=client,
        model=model,
        messages=messages,
        response_schema=request.response_schema,
        provider=provider,
        max_tokens=request.max_output_tokens,
        token_param=token_param,
        extra_kwargs=extra_kwargs,
    )
