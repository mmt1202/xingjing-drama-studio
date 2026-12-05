from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from typing import Any
from uuid import uuid4

from sqlalchemy import or_, update
from sqlalchemy.exc import IntegrityError

from lib.db import async_session_factory

from .models import ConversationRow, CreativeTurnRow, TurnInput
from .types import CreativeError

_CLAIM_LIFETIME = timedelta(minutes=4)


@dataclass(frozen=True, slots=True)
class TurnClaim:
    revision: int
    exchanges: list[dict[str, Any]]
    token: str | None
    fingerprint: str


def _digest(value: Any) -> str:
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def scope_id(tenant: str, workspace: str, project: str, actor: str, topic: str, scope: str) -> str:
    return _digest([tenant, workspace, project, actor, topic, scope])


def conversation_view(revision: int, exchanges: list[dict[str, Any]]) -> dict[str, Any]:
    last = exchanges[-1] if exchanges else {}
    return {
        "messages": [message for item in exchanges for message in (item["user"], item["assistant"])],
        "proposal": last.get("proposal"),
        "references": (last.get("proposal") or {}).get("references", []),
        "revision": revision,
    }


async def read_conversation(id: str) -> dict[str, Any]:
    async with async_session_factory() as session:
        row = await session.get(ConversationRow, id)
        view = conversation_view(row.revision, row.exchanges) if row else conversation_view(0, [])
        if row and row.exchanges:
            last = await session.get(CreativeTurnRow, (id, row.exchanges[-1]["user"]["id"]))
            if last and last.state.get("applied") and view["proposal"]:
                view["proposal"] = {**view["proposal"], "applied": last.state["applied"]}
        return view


async def shot_proposal(scope: str, turn_id: str) -> dict[str, Any]:
    async with async_session_factory() as session:
        row = await session.get(ConversationRow, scope)
        for item in row.exchanges if row else []:
            if (
                item["user"]["id"] == turn_id
                and item["proposal"].get("action") == "rewriteShotDescription"
                and item.get("shotTarget")
            ):
                return item["shotTarget"]
    raise CreativeError("CREATIVE_TURN_NOT_FOUND", 404)


async def claim_turn(id: str, turn: TurnInput) -> TurnClaim:
    now = datetime.now(UTC)
    payload = turn.model_dump(exclude={"expectedRevision"})
    if not turn.aiOptions:
        payload.pop("aiOptions", None)
    if not turn.action:
        payload.pop("action", None)
    fingerprint = _digest(payload)
    token = uuid4().hex
    async with async_session_factory() as session, session.begin():
        row = await session.get(ConversationRow, id)
        if row:
            for item in row.exchanges:
                if item["user"]["id"] == turn.clientTurnId:
                    if item["fingerprint"] != fingerprint:
                        raise CreativeError("CREATIVE_TURN_CONFLICT", 409)
                    return TurnClaim(row.revision, row.exchanges, None, fingerprint)
        revision, exchanges = (row.revision, row.exchanges) if row else (0, [])
        if turn.expectedRevision != revision:
            raise CreativeError("CREATIVE_REVISION_CHANGED", 409)
        if row is None:
            session.add(
                ConversationRow(
                    id=id, revision=0, exchanges=[], pending_token=token, pending_until=now + _CLAIM_LIFETIME
                )
            )
            try:
                await session.flush()
            except IntegrityError as error:
                raise CreativeError("CREATIVE_TURN_BUSY", 409) from error
        else:
            result = await session.execute(
                update(ConversationRow)
                .where(
                    ConversationRow.id == id,
                    ConversationRow.revision == revision,
                    or_(ConversationRow.pending_token.is_(None), ConversationRow.pending_until <= now),
                )
                .values(pending_token=token, pending_until=now + _CLAIM_LIFETIME)
                .returning(ConversationRow.id)
                .execution_options(synchronize_session=False)
            )
            if result.scalar_one_or_none() is None:
                raise CreativeError("CREATIVE_TURN_BUSY", 409)
    return TurnClaim(revision, exchanges, token, fingerprint)


async def finish_turn(id: str, claim: TurnClaim, exchange: dict[str, Any]) -> dict[str, Any]:
    exchanges = [*claim.exchanges, exchange]
    revision = claim.revision + 1
    async with async_session_factory() as session, session.begin():
        result = await session.execute(
            update(ConversationRow)
            .where(
                ConversationRow.id == id,
                ConversationRow.revision == claim.revision,
                ConversationRow.pending_token == claim.token,
            )
            .values(revision=revision, exchanges=exchanges, pending_token=None, pending_until=None)
            .returning(ConversationRow.id)
        )
        if result.scalar_one_or_none() is None:
            raise CreativeError("CREATIVE_REVISION_CHANGED", 409)
    return conversation_view(revision, exchanges)


async def keep_claim(id: str, claim: TurnClaim) -> None:
    while True:
        await asyncio.sleep(_CLAIM_LIFETIME.total_seconds() / 3)
        async with async_session_factory() as session, session.begin():
            held = await session.scalar(
                update(ConversationRow)
                .where(ConversationRow.id == id, ConversationRow.pending_token == claim.token)
                .values(pending_until=datetime.now(UTC) + _CLAIM_LIFETIME)
                .returning(ConversationRow.id)
            )
            if held is None:
                return


async def release_turn(id: str, claim: TurnClaim) -> None:
    async with async_session_factory() as session, session.begin():
        await session.execute(
            update(ConversationRow)
            .where(
                ConversationRow.id == id,
                ConversationRow.pending_token == claim.token,
            )
            .values(pending_token=None, pending_until=None)
        )
