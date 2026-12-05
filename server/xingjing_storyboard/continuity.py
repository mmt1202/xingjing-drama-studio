from __future__ import annotations

import json
import re
import unicodedata
from hashlib import sha256
from typing import Literal, NotRequired, TypedDict, cast

from .models import Shot, ShotContinuityChange

EffectiveFrom = Literal["thisShot", "afterShot", "onlyThisShot"]


class ContinuityFact(TypedDict):
    id: str
    subject: str
    attribute: str
    value: str
    effectiveFrom: EffectiveFrom
    source: Literal["creator", "script", "shot"]
    episodeId: str
    storyboardId: str
    shotId: str
    assetId: NotRequired[str]
    shotNumber: NotRequired[str]
    evidence: NotRequired[str]


def fact_key(subject: str, attribute: str) -> tuple[str, str]:
    subject_key = unicodedata.normalize("NFKC", subject).strip().casefold()
    attribute_key = unicodedata.normalize("NFKC", attribute).strip().casefold()
    if attribute_key in {"outfit", "costume", "clothing", "服装", "穿着", "衣着", "造型服装", "trang phục"}:
        attribute_key = "wardrobe"
    if attribute_key in {"开合", "开关状态", "盖子", "lid", "open/closed", "nắp"}:
        attribute_key = "lid"
    return subject_key, attribute_key


def with_continuity(prompt: str, facts: tuple[ContinuityFact, ...]) -> str:
    no_change = {"无变化", "没有变化", "no change", "unchanged", "không thay đổi"}
    no_value = {"", "无", "没有", "none", "n/a", "không có", *no_change}
    states = "\n".join(
        f"- {fact['subject']} | {fact['attribute']} | {fact['value']}"
        for fact in facts
        if not (fact["attribute"].strip().casefold() in no_change and fact["value"].strip().casefold() in no_value)
    )
    if not states:
        return prompt
    return (
        f"{prompt}\n\nStory continuity for this shot. Preserve asset identity and layout from references, "
        f"and use the following story states when the references depict a different moment:\n{states}"
    )


def script_fact(episode_id: str, storyboard_id: str, shot_id: str, change: ShotContinuityChange) -> ContinuityFact:
    identity = sha256(
        json.dumps([storyboard_id, shot_id, change.to_dict()], ensure_ascii=False, sort_keys=True).encode()
    ).hexdigest()
    return {
        "id": identity,
        "source": "script",
        "subject": change.subject,
        "attribute": change.attribute,
        "value": change.value,
        "effectiveFrom": cast(EffectiveFrom, change.effective_from),
        "episodeId": episode_id,
        "storyboardId": storyboard_id,
        "shotId": shot_id,
        "evidence": change.evidence,
    }


_WARDROBE_ACTION = re.compile(
    r"(?:这时|进门后|进屋后|一进门|随手|慢慢|一把|正|又|先){0,2}\s*"
    r"(?P<verb>身穿|穿着|穿上|披着|披上|换上|脱下|脱掉|脱去|摘下|解下)\s*"
    r"(?P<garment>[^，。？！；、：\n,.;!?]{0,24}?(?:军大衣|大衣|外套|夹克|风衣|棉袄|斗篷|制服|长袍|"
    r"衬衣|衬衫|毛衣|袈裟|盔甲|护甲|战甲|披风|帽子|头盔|围巾|大褂))"
    r"(?=$|[\s，。？！；、：,.;!?]|的?(?:衣领|纽扣|袖口)|后|进|走|坐|放|扔|挂|搭)"
)
_REMOVAL = {"脱下", "脱掉", "脱去", "摘下", "解下"}
_INITIAL = {"身穿", "穿着", "披着"}


def literal_wardrobe_changes(shot: Shot, subjects: tuple[str, ...]) -> tuple[ShotContinuityChange, ...]:
    """Recognize direct action narration in boards whose drafts predate continuity extraction."""
    changes = []
    represented = {
        (change.paragraph_id, fact_key(change.subject, change.attribute)[0])
        for change in shot.continuity_changes
        if fact_key(change.subject, change.attribute)[1] == "wardrobe"
    }
    for anchor in shot.source_anchors:
        if anchor.kind not in {"action", "narration"}:
            continue
        for subject in subjects:
            if (anchor.paragraph_id, fact_key(subject, "")[0]) in represented:
                continue
            for mention in re.finditer(re.escape(subject), anchor.text):
                match = _WARDROBE_ACTION.match(anchor.text, mention.end())
                if match is None:
                    continue
                verb, garment = match.group("verb", "garment")
                value = f"不穿{garment}" if verb in _REMOVAL else f"穿着{garment}"
                changes.append(
                    ShotContinuityChange(
                        subject,
                        "wardrobe",
                        value,
                        "thisShot" if verb in _INITIAL else "afterShot",
                        anchor.paragraph_id,
                        anchor.text[mention.start() : match.end()],
                    )
                )
    return (*shot.continuity_changes, *changes)


def literal_lid_changes(text: str, names: tuple[str, ...]) -> tuple[tuple[str, str, str], ...]:
    """Read explicit lid actions, leaving unspecified states to the shot or its creator."""
    if not names:
        return ()
    subjects = "|".join(re.escape(name) for name in sorted(names, key=len, reverse=True))
    pattern = re.compile(
        rf"(?P<verb>掀开|揭开|打开|盖上|盖回|扣上|合上)(?:了)?(?:那只|那把|那口|那一只)?"
        rf"(?P<name>{subjects})(?:的)?(?:壶盖|盖子|盖)"
    )
    return tuple(
        (
            match.group("name"),
            "盖子打开" if match.group("verb") in {"掀开", "揭开", "打开"} else "盖子盖上",
            match.group(),
        )
        for match in pattern.finditer(text)
        if not re.search(
            r"(?:不|没有|没|别|准备|打算|想要|想|要|如果|本来要)\s*$", text[max(0, match.start() - 12) : match.start()]
        )
    )
