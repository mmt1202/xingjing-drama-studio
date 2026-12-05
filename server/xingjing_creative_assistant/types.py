from typing import Literal

CreativeTopic = Literal["script", "character", "shot", "audio"]
CreativeAction = Literal[
    "adaptScript",
    "replaceDialogue",
    "characterReference",
    "turnaround",
    "characterExpressions",
    "shotImage",
    "shotVideo",
    "rewriteShotDescription",
    "regenerateAudio",
    "none",
]
CreativeIntent = Literal["discuss", "clarify", "propose", "confirm"]
ReferenceKind = Literal["image", "video"]


class CreativeError(ValueError):
    def __init__(self, code: str, status: int = 422) -> None:
        super().__init__(code)
        self.code = code
        self.status = status
