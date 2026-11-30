"""核心叠帧规则测试: 最大值混合、公开平局规则、逐帧排除隔离、缺失图。"""

import numpy as np
import pytest

from starstack.stack import TIE_RULE, lightening_stack


def test_basic_maximum_and_dtype():
    frames = np.array([
        [[1, 5], [3, 9]],
        [[7, 2], [3, 0]],
        [[4, 5], [8, 9]],
    ], dtype=np.uint8)
    stacked, source, missing = lightening_stack(frames)
    np.testing.assert_array_equal(stacked, np.array([[7, 5], [8, 9]]))
    assert not missing.any()
    assert stacked.dtype == np.uint8


def test_tie_uses_first_occurrence():
    # 三帧在 (0,0) 都是 10; 规则要求取最早的帧 0。
    frames = np.zeros((3, 2, 2), dtype=np.uint8)
    frames[:, 0, 0] = 10
    # (1,1) 上帧 2 与帧 0 打平, 也应取帧 0。
    frames[0, 1, 1] = 4
    frames[1, 1, 1] = 2
    frames[2, 1, 1] = 4
    stacked, source, missing = lightening_stack(frames)
    assert source[0, 0] == 0
    assert source[1, 1] == 0
    # 与 numpy argmax 首次出现规则的公开定义保持一致。
    assert "first-occurrence" in TIE_RULE
    np.testing.assert_array_equal(source, np.argmax(frames, axis=0))
    # 对照: 严格更大时后来者可以赢。
    frames[2, 0, 1] = 9
    stacked2, source2, _ = lightening_stack(frames)
    assert source2[0, 1] == 2
    np.testing.assert_array_equal(source2, np.argmax(frames, axis=0))


def test_exclusion_only_affects_named_frame_pixel():
    frames = np.array([
        [[10, 0], [0, 0]],
        [[20, 0], [0, 0]],
        [[30, 0], [0, 0]],
    ], dtype=np.uint8)
    # 只在帧 2 排除 (0,0); 帧 0/1 同位置仍有资格, 结果退到帧 1 的 20。
    ex = [None, None, np.array([[True, False], [False, False]])]
    stacked, source, missing = lightening_stack(frames, ex)
    assert stacked[0, 0] == 20
    assert source[0, 0] == 1
    assert not missing.any()

    # 同一帧的排除区不影响旁边的像素: 帧 2 的 (0,1) 没有被排除。
    frames[:, 0, 1] = [1, 2, 3]
    stacked, source, _ = lightening_stack(frames, ex)
    assert stacked[0, 1] == 3
    assert source[0, 1] == 2


def test_missing_when_all_frames_unavailable():
    frames = np.full((3, 2, 2), 50, dtype=np.uint8)
    ex = [np.zeros((2, 2), dtype=bool) for _ in range(3)]
    for m in ex:
        m[0, 0] = True  # 所有帧都排除同一像素
    stacked, source, missing = lightening_stack(frames, ex, fill_value=0)
    assert missing[0, 0]
    assert source[0, 0] == -1
    assert stacked[0, 0] == 0
    assert not missing[1, 1]
    assert source[1, 1] == 0  # 其它像素照常, 平局取最早帧

    stacked7, _, _ = lightening_stack(frames, ex, fill_value=7)
    assert stacked7[0, 0] == 7


def test_rejects_wrong_shape():
    frames = np.zeros((2, 4, 4), dtype=np.uint8)
    bad = [np.ones((3, 3), dtype=bool), None]
    with pytest.raises(ValueError):
        lightening_stack(frames, bad)
    with pytest.raises(ValueError):
        lightening_stack(np.zeros((4, 4), dtype=np.uint8))
