"""预览内容生成器(本地确定性样例)。

真实系统中这里会调用排版/渲染流水线; 本地样例用确定性文本模拟, 保证:
* 同一(样册, 纸型, 语言, 设置)每次生成的文本完全一致;
* 设置变了文本一定变化(设置摘要参与文本);
* 两种语言输出各自语言的文本, 不会互相串。

生成器同时支持故障注入(测试用), 模拟重新生成中断。
"""

from __future__ import annotations

from typing import Callable, Dict

from .errors import GenerationError

_TEMPLATES = {
    "zh": (
        "样册 {catalog}\n"
        "纸型: {paper}\n"
        "语言: 中文\n"
        "页码方向: {orientation}\n"
        "页边距(mm): {margin_mm}\n"
        "正文行距: {line_spacing}\n"
        "设置版本: {revision}\n"
    ),
    "en": (
        "Catalog {catalog}\n"
        "Paper: {paper}\n"
        "Language: English\n"
        "Orientation: {orientation}\n"
        "Margin (mm): {margin_mm}\n"
        "Line spacing: {line_spacing}\n"
        "Settings revision: {revision}\n"
    ),
}

_DEFAULT_SETTINGS: Dict[str, Dict[str, object]] = {
    "A4": {
        "page_size": "A4",
        "orientation": "portrait",
        "margin_mm": 18,
        "line_spacing": 1.4,
    },
    "A3": {
        "page_size": "A3",
        "orientation": "landscape",
        "margin_mm": 24,
        "line_spacing": 1.5,
    },
}


def default_settings() -> Dict[str, Dict[str, object]]:
    return {paper: dict(values) for paper, values in _DEFAULT_SETTINGS.items()}


class PreviewGenerator:
    """根据纸型设置与语言生成确定性预览文本。"""

    def generate(
        self,
        catalog: str,
        paper: str,
        language: str,
        settings: Dict[str, object],
        settings_revision: int,
    ) -> str:
        template = _TEMPLATES.get(language)
        if template is None:
            raise GenerationError(f"不支持的语言: {language}")
        return template.format(
            catalog=catalog,
            paper=paper,
            orientation=settings.get("orientation", "portrait"),
            margin_mm=settings.get("margin_mm", 0),
            line_spacing=settings.get("line_spacing", 1.0),
            revision=settings_revision,
        )


# 可注入的故障钩子: 签名与 PreviewGenerator.generate 相同, 抛 GenerationError
# 即模拟一次生成失败。测试通过服务构造函数注入。
GenerateHook = Callable[[str, str, str, Dict[str, object], int], str]
