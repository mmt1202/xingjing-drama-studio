from __future__ import annotations

import unicodedata
from collections.abc import Callable
from typing import get_args

from sqlalchemy.exc import SQLAlchemyError

from lib.episode_ledger import ordered_episode_entries
from lib.project_manager import get_project_manager
from server.xingjing_assets.visual_identity import VisualIdentity, identity_matches, identity_name, identity_root
from server.xingjing_storyboard.continuity import (
    ContinuityFact,
    EffectiveFrom,
    fact_key,
    literal_lid_changes,
    literal_wardrobe_changes,
    script_fact,
)
from server.xingjing_storyboard.errors import ContractViolation
from server.xingjing_storyboard.models import AssetKind, Shot, ShotContinuityChange, Storyboard, StoryboardStatus
from server.xingjing_storyboard.ports import StoryboardRepository
from server.xingjing_storyboard.service import AccessContext
from server.xingjing_storyboard_persistence.continuity_repository import (
    SavedContinuity,
    SqlAlchemyContinuityRepository,
    continuity_decision_id,
)


class StoryContinuity:
    def __init__(
        self,
        boards: StoryboardRepository,
        decisions: SqlAlchemyContinuityRepository,
        asset_identities: Callable[[AccessContext], dict[str, VisualIdentity]],
    ) -> None:
        self._boards = boards
        self._decisions = decisions
        self._asset_identities = asset_identities

    def record(
        self,
        context: AccessContext,
        board: Storyboard,
        shot: Shot,
        *,
        expected_version: int,
        subject: str,
        subject_id: str | None = None,
        attribute: str,
        value: str,
        effective_from: EffectiveFrom,
        request_key: str,
    ) -> ContinuityFact:
        subject, attribute, value = subject.strip(), attribute.strip(), value.strip()
        if not request_key.strip() or len(request_key) > 128:
            raise ContractViolation("IDEMPOTENCY_KEY_REQUIRED")
        if type(expected_version) is not int or expected_version <= 0:
            raise ContractViolation("INVALID_STORYBOARD_VERSION")
        if effective_from not in get_args(EffectiveFrom) or any(
            not text or len(text) > limit for text, limit in ((subject, 128), (attribute, 64), (value, 600))
        ):
            raise ContractViolation("STORYBOARD_CONTINUITY_INVALID")
        if subject_id and not any(
            ref.asset_id == subject_id and ref.kind != AssetKind.VOICE for ref in shot.asset_references
        ):
            raise ContractViolation("STORYBOARD_CONTINUITY_INVALID")
        fact: ContinuityFact = {
            "id": continuity_decision_id(context.scope, context.actor_id, request_key),
            "subject": subject,
            "attribute": attribute,
            "value": value,
            "effectiveFrom": effective_from,
            "source": "creator",
            "episodeId": board.episode_id,
            "storyboardId": board.storyboard_id,
            "shotId": shot.shot_id,
        }
        if subject_id:
            fact["assetId"] = subject_id
        try:
            return self._decisions.save(context.scope, context.actor_id, SavedContinuity(fact, expected_version)).fact
        except SQLAlchemyError as error:
            raise ContractViolation("STORYBOARD_CONTINUITY_UNAVAILABLE") from error

    def for_shot(self, context: AccessContext, board: Storyboard, shot: Shot) -> tuple[ContinuityFact, ...]:
        boards = (*self._preceding_boards(context, board.episode_id), board)
        facts, identities = self._active_facts(context, boards, (board.storyboard_id, shot.position))
        referenced = {
            identity_root(identities, ref.asset_id) for ref in shot.asset_references if ref.kind != AssetKind.VOICE
        }
        description = unicodedata.normalize(
            "NFKC", "\n".join((shot.prompt, shot.dialogue, *(anchor.text for anchor in shot.source_anchors)))
        ).casefold()
        indexed = identity_matches(identities)
        ambiguous = _ambiguous_names(indexed)
        applicable = [
            fact
            for fact in facts
            if (fact["storyboardId"], fact["shotId"]) == (board.storyboard_id, shot.shot_id)
            or (
                identity_root(identities, asset_id) in referenced
                if (asset_id := fact.get("assetId"))
                else (identity_name(fact["subject"]) not in ambiguous and identity_name(fact["subject"]) in description)
            )
        ]
        # Older boards may only name an action in the shot description. This is
        # evidence for the current shot, not a persistent change to the script.
        props = _prop_names(shot, identities, _prop_groups(identities))
        known = {_state_key(fact, identities) for fact in applicable}
        for name, value, evidence in literal_lid_changes(shot.prompt, props):
            asset_id = _subject_for_shot(shot, name, identities, indexed, AssetKind.PROP)
            if asset_id and (asset_id, "lid") not in known:
                inferred = script_fact(
                    board.episode_id,
                    board.storyboard_id,
                    shot.shot_id,
                    ShotContinuityChange(name, "lid", value, "thisShot", shot.shot_id, evidence),
                )
                applicable.append(
                    {
                        **inferred,
                        "assetId": asset_id,
                        "source": "shot",
                        "effectiveFrom": "onlyThisShot",
                        "shotNumber": shot.shot_number,
                    }
                )
                known.add((asset_id, "lid"))
        return tuple(applicable)

    def before_bound_script(
        self, context: AccessContext, script_version_id: str, asset_snapshot_id: str
    ) -> tuple[ContinuityFact, ...]:
        matches = [
            str(item["episode"])
            for item in _project_episodes(context.project_id)
            if type(item.get("episode")) is int
            and isinstance(binding := item.get("production"), dict)
            and (binding.get("scriptVersionId"), binding.get("assetSnapshotId"))
            == (script_version_id, asset_snapshot_id)
        ]
        if len(matches) != 1:
            return ()
        facts, _ = self._active_facts(context, self._preceding_boards(context, matches[0]), None)
        return facts[-40:]

    def _preceding_boards(self, context: AccessContext, episode_id: str) -> tuple[Storyboard, ...]:
        ordered = _project_episodes(context.project_id)
        ordered_ids = [str(item["episode"]) for item in ordered if type(item.get("episode")) is int]
        if ordered_ids:
            if episode_id not in ordered_ids:
                return ()
            prior = ordered_ids[: ordered_ids.index(episode_id)]
            if not prior:
                return ()
            bindings = {str(item.get("episode")): item.get("production") for item in ordered}
        elif episode_id.isdecimal():
            prior = []
            bindings = {}
        else:
            return ()
        candidates: dict[str, Storyboard] = {}
        for board in self._boards.list(context.scope):
            if ordered_ids:
                if board.episode_id not in prior:
                    continue
            elif not board.episode_id.isdecimal() or int(board.episode_id) >= int(episode_id):
                continue
            binding = bindings.get(board.episode_id)
            if isinstance(binding, dict) and binding.get("scriptVersionId"):
                source = board.source_context
                if (
                    source is None
                    or source.script_version_id != binding["scriptVersionId"]
                    or (binding.get("assetSnapshotId") and source.asset_snapshot_id != binding["assetSnapshotId"])
                ):
                    continue
            previous = candidates.get(board.episode_id)
            if previous is None or _board_priority(board) > _board_priority(previous):
                candidates[board.episode_id] = board
        ids = prior if ordered_ids else sorted(candidates, key=int)
        return tuple(candidates[number] for number in ids if number in candidates)

    def _active_facts(
        self, context: AccessContext, boards: tuple[Storyboard, ...], target: tuple[str, int] | None
    ) -> tuple[tuple[ContinuityFact, ...], dict[str, VisualIdentity]]:
        if not boards:
            return (), {}
        try:
            identities = self._asset_identities(context)
            saved = self._decisions.list(context.scope)
        except SQLAlchemyError as error:
            raise ContractViolation("STORYBOARD_CONTINUITY_UNAVAILABLE") from error
        subjects = tuple(
            dict.fromkeys(
                name
                for name in (
                    *(
                        name
                        for identity in identities.values()
                        if identity.kind == AssetKind.CHARACTER
                        for name in identity.names
                    ),
                    *(item.fact["subject"] for item in saved),
                    *(change.subject for board in boards for shot in board.shots for change in shot.continuity_changes),
                )
                if name
            )
        )
        active: dict[tuple[str, str], ContinuityFact] = {}
        indexed = identity_matches(identities)
        prop_groups = _prop_groups(identities)
        for board in boards:
            positions = {shot.shot_id: shot.position for shot in board.shots}
            events = _board_events(board, subjects, saved, identities, indexed, prop_groups)
            limit = target[1] if target and target[0] == board.storyboard_id else len(board.shots) + 1
            for fact in sorted(events, key=lambda item: (positions[item["shotId"]], item["source"] == "creator")):
                position = positions[fact["shotId"]]
                timing = fact["effectiveFrom"]
                if position > limit or (timing == "afterShot" and position == limit):
                    continue
                if timing == "onlyThisShot" and position != limit:
                    continue
                key = _state_key(fact, identities)
                active.pop(key, None)
                active[key] = fact
        return tuple(active.values()), identities


def _state_key(fact: ContinuityFact, identities: dict[str, VisualIdentity]) -> tuple[str, str]:
    name, attribute = fact_key(fact["subject"], fact["attribute"])
    asset_id = fact.get("assetId")
    return (identity_root(identities, asset_id) if asset_id else name), attribute


def _subject_for_shot(
    shot: Shot,
    name: str,
    identities: dict[str, VisualIdentity],
    indexed: dict[tuple[str, str], list[str]],
    kind: AssetKind | None = None,
) -> str | None:
    normalized = identity_name(name)
    candidates = {
        asset_id
        for asset_kind in (
            (kind,) if kind else (AssetKind.CHARACTER, AssetKind.SCENE, AssetKind.PROP, AssetKind.COSTUME)
        )
        for asset_id in indexed.get((asset_kind.value, normalized), ())
    }
    present = {
        identity_root(identities, item.asset_id) for item in shot.asset_references if item.kind != AssetKind.VOICE
    }
    local = candidates & present
    match = local or candidates
    return next(iter(match)) if len(match) == 1 else None


def _ambiguous_names(index: dict[tuple[str, str], list[str]]) -> set[str]:
    roots: dict[str, set[str]] = {}
    for (_, name), candidates in index.items():
        roots.setdefault(name, set()).update(candidates)
    return {name for name, candidates in roots.items() if len(candidates) > 1}


def _prop_groups(identities: dict[str, VisualIdentity]) -> dict[str, list[str]]:
    groups: dict[str, list[str]] = {}
    for asset_id, identity in identities.items():
        if identity.kind == AssetKind.PROP:
            names = groups.setdefault(identity_root(identities, asset_id), [])
            names.extend(name for name in identity.names if 0 < len(name) <= 128)
    return groups


def _prop_names(shot: Shot, identities: dict[str, VisualIdentity], groups: dict[str, list[str]]) -> tuple[str, ...]:
    props = {identity_root(identities, ref.asset_id) for ref in shot.asset_references if ref.kind == AssetKind.PROP}
    return tuple(dict.fromkeys(name for asset_id in sorted(props) for name in groups.get(asset_id, ())))


def _board_priority(board: Storyboard) -> tuple[bool, float, str]:
    return board.status == StoryboardStatus.FROZEN, board.created_at.timestamp(), board.storyboard_id


def _project_episodes(project_id: str) -> list[dict[str, object]]:
    try:
        return ordered_episode_entries(get_project_manager().load_project(project_id, read_only=True))
    except (FileNotFoundError, ValueError):
        return []


def _board_events(
    board: Storyboard,
    subjects: tuple[str, ...],
    saved: tuple[SavedContinuity, ...],
    identities: dict[str, VisualIdentity],
    indexed: dict[tuple[str, str], list[str]],
    prop_groups: dict[str, list[str]],
) -> tuple[ContinuityFact, ...]:
    # Consecutive shots can quote the same paragraph. An event described by that paragraph
    # starts in its first shot or completes in its last shot, according to the event.
    script_events: dict[tuple[str, str, str, str, str], ContinuityFact] = {}
    shots = {shot.shot_id: shot for shot in board.shots}
    for shot in board.shots:
        changes = literal_wardrobe_changes(shot, subjects)
        props = _prop_names(shot, identities, prop_groups)
        explicit = {
            (_subject_for_shot(shot, change.subject, identities, indexed), change.paragraph_id)
            for change in changes
            if fact_key(change.subject, change.attribute)[1] == "lid"
        }
        changes += tuple(
            ShotContinuityChange(name, "lid", value, "thisShot", anchor.paragraph_id, evidence)
            for anchor in shot.source_anchors
            if anchor.kind in {"action", "narration"}
            for name, value, evidence in literal_lid_changes(anchor.text, props)
            if (_subject_for_shot(shot, name, identities, indexed, AssetKind.PROP), anchor.paragraph_id) not in explicit
        )
        for change in changes:
            fact = script_fact(board.episode_id, board.storyboard_id, shot.shot_id, change)
            asset_id = _subject_for_shot(shot, change.subject, identities, indexed)
            if asset_id:
                fact["assetId"] = asset_id
            fact["shotNumber"] = shot.shot_number
            key = (
                *_state_key(fact, identities),
                change.paragraph_id,
                change.evidence,
                change.effective_from,
            )
            if change.effective_from == "thisShot":
                script_events.setdefault(key, fact)
            else:
                script_events[key] = fact
    creator_events = []
    for item in saved:
        if item.fact["storyboardId"] != board.storyboard_id:
            continue
        shot_id = _resolve_anchor(board, item)
        if shot_id is not None:
            shot = shots[shot_id]
            fact: ContinuityFact = {**item.fact, "shotId": shot_id, "shotNumber": shot.shot_number}
            if not fact.get("assetId") and (asset_id := _subject_for_shot(shot, fact["subject"], identities, indexed)):
                fact["assetId"] = asset_id
            creator_events.append(fact)
    return (*script_events.values(), *creator_events)


def _resolve_anchor(board: Storyboard, saved: SavedContinuity) -> str | None:
    shot_id = saved.fact["shotId"]
    for previous, current in zip(board.versions, board.versions[1:], strict=False):
        if current.number <= saved.board_version:
            continue
        if current.action not in {"storyboard.shot_split", "storyboard.shots_merged"}:
            continue
        old = next((shot for shot in previous.shots if shot.shot_id == shot_id), None)
        if old is None:
            continue
        current_by_id = {shot.shot_id: shot for shot in current.shots}
        if current.action == "storyboard.shot_split" and saved.fact["effectiveFrom"] == "afterShot":
            kept = current_by_id.get(shot_id)
            if kept is None or kept.shot_number != f"{old.shot_number}A":
                continue
            new = next((item for item in current.shots if item.position == kept.position + 1), None)
            if new is not None and new.shot_number == f"{old.shot_number}B":
                shot_id = new.shot_id
        elif current.action == "storyboard.shots_merged" and shot_id not in current_by_id:
            old_parent = next(
                (shot for shot in reversed(previous.shots[: old.position - 1]) if shot.shot_id in current_by_id), None
            )
            if old_parent is not None and current_by_id[old_parent.shot_id].duration_ms > old_parent.duration_ms:
                shot_id = old_parent.shot_id
    return shot_id if any(shot.shot_id == shot_id for shot in board.shots) else None
