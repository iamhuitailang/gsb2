"""核心叠帧算法。

叠帧方式
--------
夜景星轨采用**变亮(lighten / maximum)混合**: 输出像素取该位置所有
"可用帧"亮度的最大值, 即常见的最大值叠星轨。

某帧某像素不可用 = 该帧在这个像素上落在了人工排除区内(见
:mod:`starstack.geometry`)。排除只影响当前帧的当前像素, 其它帧在
同一位置仍然有资格参与。

平局规则(公开来源)
------------------
当多帧在同一像素亮度相同(同为最大值)时, 采用
`NumPy 文档对 numpy.argmax 的规定
<https://numpy.org/doc/stable/reference/generated/numpy.argmax.html>`_:
"返回最大值第一次出现的索引"(In case of multiple occurrences of the
maximum values, the indices corresponding to the **first occurrence**
are returned)。

本实现不直接调用 argmax, 而是按帧顺序做**严格大于**的就地更新
(``v > best`` 才覆盖来源), 效果与 argmax 的首次出现规则完全一致,
且把规则写成显式代码, 不依赖 argmax 的内部实现细节。

若某像素在所有帧上都不可用(被全部帧的排除区覆盖), 输出置为
``fill_value``, 来源索引记 -1, 并在 ``missing`` 图里标 True。
"""

from __future__ import annotations

import numpy as np

#: 公开的平局来源规则, 会写进 manifest, 保证重跑可读、可核对。
TIE_RULE = (
    "numpy.argmax first-occurrence rule "
    "(https://numpy.org/doc/stable/reference/generated/numpy.argmax.html): "
    "on equal brightness the earliest frame in the ordered frame list wins; "
    "implemented as strict-greater-than in-order updates"
)


def lightening_stack(frames, exclusions=None, fill_value=0):
    """对一串灰度帧做变亮叠帧, 同时产出每像素的来源帧索引。

    Parameters
    ----------
    frames:
        形状 ``(N, H, W)`` 的数组(或同形状序列), 整数/浮点亮度均可。
        帧的顺序即"来源规则"里的先后顺序。
    exclusions:
        长度 N 的序列, 每项是该帧的布尔排除遮罩(``(H, W)``, True 表示
        该像素在本帧不可用); 为 None / None 项表示本帧无排除。
    fill_value:
        所有帧都不可用的像素的填充亮度, 默认 0。

    Returns
    -------
    stacked : np.ndarray
        ``(H, W)`` 叠帧结果, dtype 与输入帧相同。
    source : np.ndarray
        ``(H, W)`` int32, 每像素取到最大亮度的那一帧的索引;
        无任何可用帧时为 -1。
    missing : np.ndarray
        ``(H, W)`` bool, True 表示该像素在所有帧上都不可用。
    """
    if not isinstance(frames, np.ndarray):
        frames = np.asarray(frames)
    if frames.ndim != 3:
        raise ValueError(f"frames 必须是 (N, H, W) 三维数组, 实际形状 {frames.shape}")
    n, h, w = frames.shape

    stacked = np.full((h, w), fill_value, dtype=frames.dtype)
    source = np.full((h, w), -1, dtype=np.int32)
    missing = np.ones((h, w), dtype=bool)

    for i in range(n):
        if exclusions is not None and i < len(exclusions) and exclusions[i] is not None:
            ex = np.asarray(exclusions[i], dtype=bool)
            if ex.shape != (h, w):
                raise ValueError(f"第 {i} 帧排除遮罩形状 {ex.shape} 与帧形状 {(h, w)} 不符")
            available = ~ex
        else:
            available = np.ones((h, w), dtype=bool)

        frame = frames[i]
        # 严格大于: 相等时保留更早的帧, 即 argmax 首次出现规则。
        take = available & (missing | (frame > stacked))
        stacked[take] = frame[take]
        source[take] = i
        missing &= ~available

    return stacked, source, missing
