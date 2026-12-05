"""Creator-approved names and links for reusing a visual asset."""

from __future__ import annotations

import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass


def identity_name(name: str) -> str:
    return unicodedata.normalize("NFKC", name).strip().casefold()


def identity_aliases(content: Mapping[str, object]) -> tuple[str, ...]:
    aliases = content.get("continuityAliases")
    if not isinstance(aliases, list):
        return ()
    return tuple(alias.strip() for alias in aliases if isinstance(alias, str) and alias.strip())


def identity_anchor(content: Mapping[str, object]) -> str | None:
    anchor = content.get("continuityAnchorId")
    return anchor if isinstance(anchor, str) and anchor else None


@dataclass(frozen=True)
class VisualIdentity:
    name: str
    kind: str
    aliases: tuple[str, ...] = ()
    anchor: str | None = None
    version_id: str | None = None
    description: str = ""

    @property
    def names(self) -> tuple[str, ...]:
        return (self.name, *self.aliases)


def identity_root(identities: Mapping[str, VisualIdentity], asset_id: str) -> str:
    identity = identities.get(asset_id)
    if identity and identity.anchor and identity.anchor != asset_id:
        parent = identities.get(identity.anchor)
        if parent and parent.kind == identity.kind and not parent.anchor:
            return identity.anchor
    return asset_id


def identity_matches(identities: Mapping[str, VisualIdentity]) -> dict[tuple[str, str], list[str]]:
    found: dict[tuple[str, str], list[str]] = {}
    for asset_id, identity in identities.items():
        root = identity_root(identities, asset_id)
        for name in identity.names:
            candidates = found.setdefault((identity.kind, identity_name(name)), [])
            if root not in candidates:
                candidates.append(root)
    return found
