from __future__ import annotations

import re

_JOINT_CUE = re.compile(
    r"([^()（）]+?)\s*[（(]\s*(?:齐唱|齊唱|合唱|齐声(?:说|喊|答)?|齊聲(?:說|喊|答)?"
    r"|齐喊|齐答|同声(?:说|喊)?|同聲(?:說|喊)?|异口同声|異口同聲"
    r"|in unison|in chorus|together|đồng thanh|hát cùng nhau)\s*[）)]",
    re.IGNORECASE,
)
_MEMBER_SEPARATOR = re.compile(r"\s*(?:与|與|、|[&,，]|\band\b|\bvà\b)\s*", re.IGNORECASE)
_CONJUNCTION = re.compile(r"(?<=\S)\s*[和及跟]\s*(?=\S)")


def joint_speaker_names(label: str) -> tuple[str, ...]:
    """Recognize a named list only when the cue explicitly says they perform together."""
    cue = _JOINT_CUE.fullmatch(label.strip())
    if not cue:
        return ()
    speakers = cue[1].strip()
    members = _MEMBER_SEPARATOR.split(speakers)
    if len(members) == 1:
        members = _CONJUNCTION.split(speakers)
    names = tuple(dict.fromkeys(member.strip() for member in members))
    return names if len(names) > 1 and all(names) else ()
