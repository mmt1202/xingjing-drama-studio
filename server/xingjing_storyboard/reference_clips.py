from __future__ import annotations

from typing import Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


class ClipRange(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True, str_strip_whitespace=True)

    startMs: int = Field(ge=0)
    endMs: int = Field(gt=0)

    @model_validator(mode="after")
    def ordered(self) -> Self:
        if self.startMs >= self.endMs:
            raise ValueError("Empty clip range")
        return self


class ReferenceClip(ClipRange):
    referenceId: str = Field(pattern=r"^creative-ref-[0-9a-f]{32}$")
    ownerId: str = Field(min_length=1)
    fileName: str = Field(min_length=1, max_length=200)
    sound: str = Field(default="", max_length=2000)


class ReferenceSegment(ClipRange):
    picture: str = Field(default="", max_length=6000)
    camera: str = Field(default="", max_length=300)
    dialogue: str = Field(default="", max_length=2000)
    sound: str = Field(default="", max_length=2000)


class ApplyReferenceSegments(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    episodeId: str = Field(min_length=1, max_length=128)
    boardId: str | None = Field(default=None, min_length=1, max_length=128)
    boardVersion: int | None = Field(default=None, ge=1)
    segments: list[ReferenceSegment] = Field(min_length=1, max_length=80)

    @model_validator(mode="after")
    def consistent(self) -> Self:
        if (self.boardId is None) != (self.boardVersion is None):
            raise ValueError("Board version required")
        if any(a.endMs > b.startMs for a, b in zip(self.segments, self.segments[1:])):
            raise ValueError("Overlapping or unordered source ranges")
        return self
