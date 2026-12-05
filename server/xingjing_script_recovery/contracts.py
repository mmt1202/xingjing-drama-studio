from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from server.xingjing_source_planning.contracts import Contract

Identifier = Annotated[str, StringConstraints(min_length=1, max_length=128)]


class Change(Contract):
    action: Literal["replace", "insert", "remove"]
    part: Literal["scene", "paragraph", "heading"]
    source_id: Identifier | None = Field(default=None, alias="sourceId")
    target_id: Identifier = Field(alias="targetId")


class ExactPassage(Contract):
    original_text: str = Field(alias="originalText", min_length=1, max_length=20_000)
    replacement_text: str = Field(alias="replacementText", max_length=20_000)
    paragraph_id: Identifier | None = Field(default=None, alias="paragraphId")


class Selection(Contract):
    revision: int = Field(ge=1)
    base_version: int = Field(alias="baseVersion", ge=1)
    source_version: int = Field(alias="sourceVersion", ge=1)
    changes: list[Change] = Field(max_length=100)
    episode: int | None = Field(default=None, ge=1)
    exact_passage: ExactPassage | None = Field(default=None, alias="exactPassage")
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]

    def receipt_payload(self) -> dict:
        excluded = {name for name in ("episode", "exact_passage") if getattr(self, name) is None}
        return self.model_dump(by_alias=True, exclude=excluded)


class Confirmation(Contract):
    selection: Selection
    preview_digest: str = Field(alias="previewDigest", pattern=r"^[a-f0-9]{64}$")
