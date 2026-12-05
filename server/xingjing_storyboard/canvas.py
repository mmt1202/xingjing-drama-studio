from __future__ import annotations

from collections import deque
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

CanvasId = Annotated[str, Field(min_length=1, max_length=256)]
Coordinate = Annotated[float, Field(ge=-32768, le=32768, allow_inf_nan=False)]
NodeKind = Literal["text", "asset", "image", "video", "candidate", "blocking"]
EdgeRole = Literal[
    "identity",
    "wardrobe",
    "expression",
    "environment",
    "layout",
    "appearance",
    "composition",
    "motion",
    "firstFrame",
    "lastFrame",
    "instruction",
    "output",
]


class CanvasModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class StageMark(CanvasModel):
    id: CanvasId
    name: str = Field(max_length=180)
    kind: Literal["actor", "prop", "camera"]
    startX: float = Field(ge=0, le=100)
    startY: float = Field(ge=0, le=100)
    endX: float = Field(ge=0, le=100)
    endY: float = Field(ge=0, le=100)


class CanvasNode(CanvasModel):
    id: CanvasId
    kind: NodeKind
    x: Coordinate
    y: Coordinate
    title: str = Field(default="", max_length=260)
    text: str = Field(default="", max_length=24000)
    directionSource: Literal["card"] | None = None
    preserve: str | None = Field(default=None, max_length=1600)
    assetId: CanvasId | None = None
    versionId: CanvasId | None = None
    candidateId: CanvasId | None = None
    taskId: CanvasId | None = None
    chatTaskId: CanvasId | None = None
    mediaType: Literal["image", "video"] | None = None
    aspectRatio: Literal["9:16", "16:9", "1:1"] | None = None
    duration: int | None = Field(default=None, ge=1, le=180)
    group: CanvasId | None = None
    marks: list[StageMark] = Field(default_factory=list, max_length=30)


class CanvasEdge(CanvasModel):
    source: CanvasId
    target: CanvasId
    role: EdgeRole


class CanvasGroup(CanvasModel):
    id: CanvasId
    name: str = Field(min_length=1, max_length=160)


class CanvasGraph(CanvasModel):
    nodes: list[CanvasNode] = Field(max_length=500)
    edges: list[CanvasEdge] = Field(max_length=1500)
    groups: list[CanvasGroup] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def validate_links(self) -> Self:
        nodes = {node.id: node for node in self.nodes}
        groups = {group.id for group in self.groups}
        if len(nodes) != len(self.nodes) or len(groups) != len(self.groups):
            raise ValueError("duplicate canvas item")
        if any(node.group is not None and node.group not in groups for node in self.nodes):
            raise ValueError("missing canvas group")
        children: dict[str, set[str]] = {key: set() for key in nodes}
        incoming = dict.fromkeys(nodes, 0)
        for edge in self.edges:
            if edge.source not in nodes or edge.target not in nodes or edge.target in children[edge.source]:
                raise ValueError("invalid canvas link")
            if edge.role == "output":
                if nodes[edge.target].kind != "candidate" or nodes[edge.source].kind not in (
                    "image",
                    "video",
                    "asset",
                    "candidate",
                ):
                    raise ValueError("invalid generation output")
            elif nodes[edge.target].kind not in ("image", "video", "text"):
                raise ValueError("invalid canvas input")
            children[edge.source].add(edge.target)
            incoming[edge.target] += 1
        ready = deque(key for key, count in incoming.items() if count == 0)
        visited = 0
        while ready:
            visited += 1
            for child in children[ready.popleft()]:
                incoming[child] -= 1
                if incoming[child] == 0:
                    ready.append(child)
        if visited != len(nodes):
            raise ValueError("cyclic canvas link")
        return self


class SaveCanvas(CanvasModel):
    expectedRevision: int = Field(ge=0)
    graph: CanvasGraph
