"""模拟的"校样生成"。

真实服务里这一步是耗时的外部生成; 这里用一个纯函数加上可配置的耗时来
模拟, 让并发、取消、重启等时序问题可以稳定复现。
"""

from __future__ import annotations

# 常见的校对替换规则, 仅用于让输出看起来确实"校过一遍"。
_REPLACEMENTS = (
    ("，", ","),
    ("。。", "。"),
    ("！", "!"),
    ("？", "?"),
    ("；", ";"),
)


def proofread(text: str) -> str:
    """对输入文本做一次确定性的校对, 同样的输入永远得到同样的输出。"""
    result = text.strip()
    for old, new in _REPLACEMENTS:
        result = result.replace(old, new)
    # 合并多余空白。
    result = " ".join(result.split())
    return result
