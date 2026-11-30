"""几何与工程文件测试。"""

import os

import numpy as np

from starstack.geometry import (
    bresenham,
    normalize_rect,
    rasterize_rects,
    rasterize_regions,
    rect_around_segment,
)
from starstack.project import (
    add_exclusion,
    clear_exclusions,
    frames_from_list,
    load_project,
    new_project,
    save_project,
)


def test_bresenham_horizontal_vertical_diagonal():
    assert bresenham((0, 0), (3, 0)) == [(0, 0), (1, 0), (2, 0), (3, 0)]
    assert bresenham((2, 1), (2, -1)) == [(2, 1), (2, 0), (2, -1)]
    diag = bresenham((0, 0), (2, 2))
    assert diag == [(0, 0), (1, 1), (2, 2)]
    # 对称性: 反向给点得到同一组像素。
    assert sorted(bresenham((5, 8), (1, 2))) == sorted(bresenham((1, 2), (5, 8)))


def test_rect_around_segment_covers_line():
    p0, p1 = (3, 7), (10, 2)
    line = set(bresenham(p0, p1))
    x0, y0, x1, y1 = rect_around_segment(p0, p1, pad=1)
    for x, y in line:
        assert x0 <= x < x1 and y0 <= y < y1
    assert (x0, y0, x1, y1) == (2, 1, 12, 9)


def test_rasterize_and_clamp_half_open():
    shape = (4, 5)
    assert normalize_rect((-2, -1, 100, 2), shape) == (0, 0, 5, 2)
    assert normalize_rect((2, 2, 2, 3), shape) is None  # 空矩形
    mask = rasterize_rects([(1, 1, 3, 3)], shape)
    expected = np.zeros(shape, dtype=bool)
    expected[1:3, 1:3] = True
    np.testing.assert_array_equal(mask, expected)
    # 半开: x1/y1 不在区内。
    assert not mask[3, 2] and not mask[2, 3]


def test_project_roundtrip_and_per_frame_exclusions(tmp_path):
    frames = [str(tmp_path / f"f{i:03d}.png") for i in range(5)]
    proj = new_project(frames)
    add_exclusion(proj, 2, [1, 2, 3, 4])
    add_exclusion(proj, 2, [0, 0, 1, 1])
    add_exclusion(proj, 4, [5, 5, 6, 6])
    path = tmp_path / "proj.json"
    save_project(proj, path)
    again = load_project(path)
    assert again["frames"] == frames
    assert again["exclusions"]["2"] == [[1, 2, 3, 4], [0, 0, 1, 1]]
    assert again["exclusions"]["4"] == [[5, 5, 6, 6]]
    clear_exclusions(again, 2)
    assert "2" not in again["exclusions"]
    clear_exclusions(again)
    assert again["exclusions"] == {}


def test_rasterize_mixed_regions():
    shape = (4, 5)
    regions = [
        {"type": "pixels", "points": [[0, 0], [4, 3], [99, 99]]},  # 越界点忽略
        {"type": "rect", "xy": [2, 1, 4, 2]},
        [1, 3, 2, 4],  # 裸列表按矩形
    ]
    mask = rasterize_regions(regions, shape)
    assert mask[0, 0] and mask[3, 4] and not mask[0, 1]
    assert mask[1, 2] and mask[1, 3] and not mask[2, 2]
    assert mask[3, 1]
    # 矩形与像素集合混用, 取并集。
    assert int(mask.sum()) == 2 + 2 + 1


def test_frames_from_list_resolves_relative(tmp_path):
    sub = tmp_path / "imgs"
    sub.mkdir()
    for n in ("a.png", "b.png"):
        (sub / n).write_bytes(b"x")
    lst = tmp_path / "order.txt"
    lst.write_text("# comment\n\nimgs/a.png\nimgs/b.png\n", encoding="utf-8")
    paths = frames_from_list(str(lst))
    assert [os.path.basename(p) for p in paths] == ["a.png", "b.png"]
    assert all(os.path.isabs(p) for p in paths)
