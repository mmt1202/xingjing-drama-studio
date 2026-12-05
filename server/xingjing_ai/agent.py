"""Apply assistant choices inside the SDK actor, between complete turns."""

from __future__ import annotations

from dataclasses import replace
from time import monotonic
from typing import Any
from uuid import uuid4

from lib.db import async_session_factory
from lib.db.models.custom_provider import CustomProvider
from lib.openai_shared import create_openai_client
from lib.text_backends.base import TextGenerationRequest
from lib.text_backends.deepseek_search import research

from .service import AiConfigurationError, record_execution, resolve_execution


def assistant_callbacks(project_id: str, initial_options: Any, managed_ref: list, client_type: Any):
    configured = False

    async def prepare(command):
        nonlocal configured
        snapshot = None
        if command.ai_project_id == project_id:
            snapshot = await resolve_execution(
                "assistant",
                project_id,
                options=command.ai_options.get("assistant", {}),
                request_key=f"assistant:{uuid4()}",
            )
        elif command.ai_options.get("assistant"):
            raise AiConfigurationError("PERMISSION_DENIED", 403)
        if snapshot is None:
            if command.ai_options.get("assistant"):
                raise AiConfigurationError("AI_CHANNEL_UNAVAILABLE")
            if configured:
                configured = False
                managed = managed_ref[0]
                resume = getattr(managed, "resolved_sdk_id", None) or initial_options.resume
                restored = replace(initial_options, resume=resume, session_id=None)
                if managed:
                    managed.assistant_model = initial_options.model
                return lambda: client_type(options=restored)
            return None
        configured = True
        command.ai_execution = snapshot
        command.ai_started = monotonic()
        await record_execution(snapshot, status="running")
        config = snapshot["config"]
        async with async_session_factory() as session:
            provider = await session.get(CustomProvider, int(snapshot["model"]["provider"].removeprefix("custom-")))
        if provider is None:
            raise ValueError("AI_MODEL_UNAVAILABLE")
        model = snapshot["model"]["model"]
        env = {
            **initial_options.env,
            "ANTHROPIC_BASE_URL": "https://api.deepseek.com/anthropic",
            "ANTHROPIC_AUTH_TOKEN": provider.api_key,
            "ANTHROPIC_API_KEY": "",
        }
        for name in (
            "ANTHROPIC_MODEL",
            "ANTHROPIC_DEFAULT_HAIKU_MODEL",
            "ANTHROPIC_DEFAULT_SONNET_MODEL",
            "ANTHROPIC_DEFAULT_OPUS_MODEL",
            "CLAUDE_CODE_SUBAGENT_MODEL",
        ):
            env[name] = model
        managed = managed_ref[0]
        resume = getattr(managed, "resolved_sdk_id", None) or initial_options.resume
        options = replace(
            initial_options,
            env=env,
            model=model,
            fallback_model=None,
            thinking={"type": "enabled", "budget_tokens": 32768}
            if config["thinking"] == "on"
            else {"type": "disabled"},
            effort=config["effort"] if config["thinking"] == "on" else None,
            resume=resume,
            session_id=None,
            allowed_tools=[t for t in initial_options.allowed_tools if t not in {"WebSearch", "WebFetch"}],
            disallowed_tools=list(set([*initial_options.disallowed_tools, "WebSearch", "WebFetch"])),
        )
        command.ai_execution = snapshot
        command.ai_started = monotonic()
        if managed:
            managed.assistant_model = model
        if config["search"] != "off":
            messages = None
            if isinstance(command.prompt, str):
                prompt = command.prompt
            else:
                messages = [item async for item in command.prompt]
                prompt = "\n".join(str(item.get("message", {}).get("content", "")) for item in messages)
            client = create_openai_client(api_key=provider.api_key, base_url=provider.base_url, max_retries=0)
            try:
                context, evidence = await research(
                    client,
                    model,
                    TextGenerationRequest(
                        prompt=prompt,
                        thinking=config["thinking"],
                        reasoning_effort=config["effort"],
                        search_mode=config["search"],
                        search_strength=config["searchStrength"],
                    ),
                )
            except Exception as error:
                await record_execution(
                    snapshot,
                    status="failed",
                    call={
                        "search": getattr(error, "evidence", None),
                        "latencyMs": round((monotonic() - command.ai_started) * 1000),
                    },
                )
                raise
            finally:
                await client.close()
            await record_execution(
                snapshot,
                status="running",
                call={
                    "search": evidence,
                    "inputTokens": evidence["inputTokens"],
                    "outputTokens": evidence["outputTokens"],
                    "reasoningTokens": evidence["reasoningTokens"],
                    "latencyMs": round((monotonic() - command.ai_started) * 1000),
                },
            )
            if messages is None:
                command.prompt = prompt + context
            else:

                async def enriched():
                    for index, item in enumerate(messages):
                        if index == len(messages) - 1:
                            content = item.get("message", {}).get("content", "")
                            content = (
                                content + context
                                if isinstance(content, str)
                                else [*content, {"type": "text", "text": context}]
                            )
                            item = {**item, "message": {**item["message"], "content": content}}
                        yield item

                command.prompt = enriched()
        return lambda: client_type(options=options)

    async def complete(command):
        if command.ai_execution:
            usage = command.ai_usage or {}
            await record_execution(
                command.ai_execution,
                call={
                    "model": command.ai_execution["model"]["model"],
                    "inputTokens": usage.get("input_tokens"),
                    "outputTokens": usage.get("output_tokens"),
                    "reasoningTokens": None,
                    "latencyMs": round((monotonic() - command.ai_started) * 1000),
                },
                status="failed" if command.error else command.ai_outcome,
            )

    return prepare, complete
