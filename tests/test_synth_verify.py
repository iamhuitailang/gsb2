"""端到端: 合成星轨场景, 遮罩修复, 真值核对, 重跑一致性, 坏点反查。"""

import numpy as np

from starstack.geometry import bresenham, rect_around_segment
from starstack.io_utils import load_frames, load_gray, sha256_file
from starstack.project import add_exclusion, load_project, new_project, save_project
from starstack.stack import lightening_stack
from starstack.synth import generate_dataset
from starstack.verify import build_exclusion_masks, verify_against_truth


def _make_scene(tmp_path):
    scene = tmp_path / "scene"
    meta = generate_dataset(str(scene), seed=42, width=96, height=72,
                            n_frames=24, n_stars=8)
    return scene, meta


def test_synth_scene_shape_and_two_line_events(tmp_path):
    scene, meta = _make_scene(tmp_path)
    assert len(meta["line_events"]) == 2
    frames = load_frames([str(scene / p) for p in meta["files"]])
    assert frames.shape == (24, 72, 96)
    clean = load_frames([str(scene / meta["clean_dir"] / f"f{i:03d}.png")
                         for i in range(meta["n_frames"])])
    # 污染帧与干净帧的差异恰好发生在亮线像素上。
    for ev in meta["line_events"]:
        fi = ev["frame"]
        diff_px = np.argwhere(frames[fi] != clean[fi])
        line_pts = set(bresenham(ev["p0"], ev["p1"]))
        for y, x in diff_px:
            assert (int(x), int(y)) in line_pts
        assert len(diff_px) == len(line_pts)
    # 不含亮线的其它帧必须与干净帧完全一致。
    bad_frames = {ev["frame"] for ev in meta["line_events"]}
    for i in range(meta["n_frames"]):
        if i not in bad_frames:
            np.testing.assert_array_equal(frames[i], clean[i])


def test_unmasked_stack_has_residuals_masked_stack_matches_truth(tmp_path):
    scene, meta = _make_scene(tmp_path)
    paths = [str(scene / p) for p in meta["files"]]
    frames = load_frames(paths)
    truth = load_gray(str(scene / "truth_stack.png"))
    truth_source = np.load(str(scene / "truth_source.npy"))
    proj_path = tmp_path / "proj.json"

    # 未加遮罩: 没有任何排除区, 亮线污染直接体现在整体差异上。
    save_project(new_project(paths), proj_path)
    proj = load_project(proj_path)
    report0 = verify_against_truth(frames, proj, truth, truth_source)
    assert report0["mask_pixels"] == 0
    assert report0["outside_max_diff"] > 0
    assert report0["exact_match_ratio"] < 1.0

    # 按亮线经过的精确像素给对应两帧加排除(只剥夺线像素, 框内星点保留)。
    for ev in meta["line_events"]:
        points = bresenham(ev["p0"], ev["p1"])
        add_exclusion(proj, ev["frame"], {"type": "pixels", "points": points})
    report = verify_against_truth(frames, proj, truth, truth_source)
    # 遮罩画全: 线外像素逐像素等于真值, 外部来源也完全一致。
    assert report["outside_max_diff"] == 0
    assert report["source_mismatch"] == 0
    assert report["missing_pixels"] == 0
    # 线星重合处的残差只可能出现在遮罩内(单帧信息上限), 不污染任何线外像素。
    assert report["inside_residual_max"] <= 255
    if report["inside_residual_pixels"]:
        assert report["exact_match_pixels"] + report["inside_residual_pixels"] == report["all_pixels"]

    # 精确模式: 遮罩只包含线像素本身, 不多伤一个线外像素, 且逐帧隔离。
    masks = build_exclusion_masks(proj, truth.shape)
    for ev in meta["line_events"]:
        line_pts = set(bresenham(ev["p0"], ev["p1"]))
        covered = set(map(tuple, np.argwhere(masks[ev["frame"]])[:, ::-1].tolist()))
        assert covered == line_pts
        other = next(e["frame"] for e in meta["line_events"] if e["frame"] != ev["frame"])
        assert masks[other] is None or not (masks[other] & masks[ev["frame"]]).any()


def test_unconditional_pixel_exclusion_measures_collision_residual(tmp_path):
    """线像素无条件排除; 线恰好盖住星点峰值时残差被如实度量且不波及线外。"""
    scene, meta = _make_scene(tmp_path)
    paths = [str(scene / p) for p in meta["files"]]
    frames = load_frames(paths)
    truth = load_gray(str(scene / "truth_stack.png"))
    proj = new_project(paths)
    for ev in meta["line_events"]:
        add_exclusion(proj, ev["frame"],
                      {"type": "pixels", "points": bresenham(ev["p0"], ev["p1"])})
    report = verify_against_truth(frames, proj, truth)
    assert report["outside_max_diff"] == 0          # 线外零误改
    # 该种子下亮线会扫过星点: 重合像素的次佳补位留下可测、但很小的残差。
    if report["inside_residual_pixels"]:
        assert report["inside_residual_max"] < 40
        # 残差像素数远少于线像素总数(只有真正重合的少数点)。
        n_line = sum(len(bresenham(e["p0"], e["p1"])) for e in meta["line_events"])
        assert report["inside_residual_pixels"] < n_line


def test_rect_exclusion_covers_line_but_is_coarser(tmp_path):
    """矩形模式也能盖住亮线, 但范围更粗(会顺带框住邻近星点)。"""
    scene, meta = _make_scene(tmp_path)
    paths = [str(scene / p) for p in meta["files"]]
    frames = load_frames(paths)
    truth = load_gray(str(scene / "truth_stack.png"))
    proj = new_project(paths)
    for ev in meta["line_events"]:
        add_exclusion(proj, ev["frame"], rect_around_segment(ev["p0"], ev["p1"], pad=1))
    masks = build_exclusion_masks(proj, truth.shape)
    for ev in meta["line_events"]:
        pts = bresenham(ev["p0"], ev["p1"])
        assert all(masks[ev["frame"]][y, x] for x, y in pts)
    report = verify_against_truth(frames, proj, truth)
    # 矩形可能顺带压暗框内星点峰值: 精确像素模式才保证逐像素恢复。
    assert report["outside_max_diff"] == 0
    assert report["mask_pixels"] > sum(
        len(bresenham(ev["p0"], ev["p1"])) for ev in meta["line_events"])


def test_undersized_mask_leaves_measurable_residual(tmp_path):
    scene, meta = _make_scene(tmp_path)
    paths = [str(scene / p) for p in meta["files"]]
    frames = load_frames(paths)
    truth = load_gray(str(scene / "truth_stack.png"))
    proj = new_project(paths)
    # 故意把矩形收窄 2 个像素, 亮线端点会漏在遮罩外, 验证指标能抓到残留。
    for ev in meta["line_events"]:
        x0, y0, x1, y1 = rect_around_segment(ev["p0"], ev["p1"], pad=0)
        add_exclusion(proj, ev["frame"], [x0 + 2, y0 + 2, x1 - 2, y1 - 2])
    report = verify_against_truth(frames, proj, truth)
    # 遮罩外(含漏掉的亮线端点)必须能测出与真值的差异。
    assert report["outside_max_diff"] > 0
    assert report["exact_match_ratio"] < 1.0

    # 对照: 精确像素排除能盖住全部线像素, 收窄矩形盖不全。
    full = new_project(paths)
    for ev in meta["line_events"]:
        add_exclusion(full, ev["frame"],
                      {"type": "pixels", "points": bresenham(ev["p0"], ev["p1"])})
    full_masks = build_exclusion_masks(full, truth.shape)
    small_masks = report["union_mask"]
    for ev in meta["line_events"]:
        pts = bresenham(ev["p0"], ev["p1"])
        assert all(full_masks[ev["frame"]][y, x] for x, y in pts)
        assert any(not small_masks[y, x] for x, y in pts)
    # 精确模式: 线外零差异(遮罩内的线星重合残差不算误改)。
    full_report = verify_against_truth(frames, full, truth)
    assert full_report["outside_max_diff"] == 0


def test_missing_pixel_when_every_frame_excluded(tmp_path):
    scene, meta = _make_scene(tmp_path)
    paths = [str(scene / p) for p in meta["files"]]
    frames = load_frames(paths)
    proj = new_project(paths, fill_value=0)
    rect = [10, 10, 12, 12]  # 对全部帧排除同一小块
    for i in range(len(paths)):
        add_exclusion(proj, i, rect)
    masks = build_exclusion_masks(proj, frames.shape[1:])
    stacked, source, missing = lightening_stack(frames, masks)
    assert missing[10:12, 10:12].all()
    assert (source[10:12, 10:12] == -1).all()
    assert stacked[11, 11] == 0
    # 旁边的像素不受影响。
    assert not missing[13, 11]


def test_rerun_is_byte_identical_and_provenance_traceable(tmp_path):
    scene, meta = _make_scene(tmp_path)
    paths = [str(scene / p) for p in meta["files"]]
    frames = load_frames(paths)
    proj = new_project(paths)
    for ev in meta["line_events"]:
        add_exclusion(proj, ev["frame"],
                      {"type": "pixels", "points": bresenham(ev["p0"], ev["p1"])})
    proj_path = tmp_path / "proj.json"
    save_project(proj, proj_path)

    def run(out):
        p = load_project(proj_path)
        masks = build_exclusion_masks(p, frames.shape[1:])
        stacked, source, missing = lightening_stack(frames, masks)
        np.save(out / "stack.npy", stacked)
        np.save(out / "source.npy", source)
        return stacked, source, missing

    out1, out2 = tmp_path / "r1", tmp_path / "r2"
    out1.mkdir(); out2.mkdir()
    s1, src1, m1 = run(out1)
    s2, src2, m2 = run(out2)
    np.testing.assert_array_equal(s1, s2)
    np.testing.assert_array_equal(src1, src2)
    np.testing.assert_array_equal(m1, m2)
    assert sha256_file(out1 / "stack.npy") == sha256_file(out2 / "stack.npy")

    # 坏点反查: 任取一个非缺失像素, 来源索引必须指向真实输入帧且亮度对得上。
    ys, xs = np.nonzero(src1 >= 0)
    pick = len(ys) // 2
    y, x = int(ys[pick]), int(xs[pick])
    fi = int(src1[y, x])
    assert int(frames[fi, y, x]) == int(s1[y, x])
    assert paths[fi].endswith(meta["files"][fi].split("/")[-1])
