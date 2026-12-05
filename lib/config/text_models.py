"""Text controls shared by the model picker and provider request builders."""

from dataclasses import dataclass
from urllib.parse import urlsplit

from lib.config.url_utils import is_official_openai_base_url


@dataclass(frozen=True)
class TextModelControls:
    efforts: tuple[str, ...] = ()
    thinking_required: bool = False
    search_engine: str | None = None

    def catalog_fields(self) -> dict:
        return {
            "thinking": bool(self.efforts),
            "thinkingRequired": self.thinking_required,
            "efforts": list(self.efforts),
            "search": self.search_engine is not None,
            "searchEngine": self.search_engine,
            "searchScopes": OPENAI_SEARCH_LIMITS if self.search_engine == "openai" else None,
        }


_GPT5 = TextModelControls(("low", "medium", "high", "xhigh"), search_engine="openai")
_GPT6 = TextModelControls(("low", "medium", "high", "xhigh", "max"), True, "openai")
_DEEPSEEK = TextModelControls(("low", "high", "max"), search_engine="deepseek")

OPENAI_TEXT_CONTROLS = {
    "gpt-6.2-astra": _GPT6,
    "gpt-6.2-sol": _GPT6,
    "gpt-5.5": _GPT5,
    "gpt-5.4": _GPT5,
    "gpt-5.4-mini": _GPT5,
    "gpt-5.4-nano": _GPT5,
}
DEEPSEEK_TEXT_CONTROLS = {"deepseek-v4-pro": _DEEPSEEK, "deepseek-flash": _DEEPSEEK}

# Hosted search limits total tool calls, including page opens. The provider
# controls result counts, so these are intentionally separate from Search/Fetch.
OPENAI_SEARCH_LIMITS = {
    "light": {"toolCalls": 1, "contextSize": "low"},
    "standard": {"toolCalls": 3, "contextSize": "medium"},
    "deep": {"toolCalls": 6, "contextSize": "high"},
}


def text_model_controls(base_url: str | None, model: str) -> TextModelControls:
    url = (base_url or "").strip()
    if is_official_openai_base_url(url) and (not url or urlsplit(url).scheme == "https"):
        return OPENAI_TEXT_CONTROLS.get(model, TextModelControls())
    if urlsplit(url).hostname == "api.deepseek.com" and urlsplit(url).scheme == "https":
        return DEEPSEEK_TEXT_CONTROLS.get(model, TextModelControls())
    return TextModelControls()
