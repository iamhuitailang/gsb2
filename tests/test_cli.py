"""CLI 冒烟测试: 走一遍主要子命令。"""

import json
import os
import subprocess
import sys

from starstack.geometry import rect_around_segment
from starstack.project import load_project, save_project
from starstack.synth import generate_dataset

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _run(cwd, *args):
    # cwd 固定在仓库根: 包从这里导入, 数据目录与代码目录分离,
    # 所有数据路径都以绝对路径传入。
    return subprocess.run(
        [sys.executable, "-m", "starstack.cli", *args],
        cwd=REPO_ROOT, capture_output=True, text=True, check=True,
    )


def test_full_cli_flow(tmp_path):
    scene = tmp_path / "scene"
    meta = generate_dataset(str(scene), width=80, height=60, n_frames=16, n_stars=6)
    proj = tmp_path / "proj.json"
    out = tmp_path / "out"

    _run(tmp_path, "init", "-p", str(proj), "--glob", str(scene / "frames" / "f*.png"))
    _run(tmp_path, "frames", "-p", str(proj))
    _run(tmp_path, "view", "-p", str(proj), "-i", "0")
    _run(tmp_path, "accumulate", "-p", str(proj))
    _run(tmp_path, "query", "-p", str(proj), "-x", "10", "-y", "10")

    # 手工矩形模式仍可用(框选整片区域); 主验证改用精确像素模式。
    rect = rect_around_segment(meta["line_events"][0]["p0"],
                               meta["line_events"][0]["p1"])
    _run(tmp_path, "mask", "add", "-p", str(proj),
         "-f", str(meta["line_events"][0]["frame"]),
         "-r", ",".join(str(v) for v in rect))
    _run(tmp_path, "mask", "clear", "-p", str(proj))
    # 从 meta 自动按亮线像素精确排除, 不伤框内星点。
    _run(tmp_path, "mask", "add", "-p", str(proj),
         "--from-meta", str(scene / "meta.json"))
    listed = _run(tmp_path, "mask", "list", "-p", str(proj))
    assert "共 2 个排除区" in listed.stdout
    saved = load_project(proj)
    for regions in saved["exclusions"].values():
        assert regions[0]["type"] == "pixels" and len(regions[0]["points"]) > 1

    _run(tmp_path, "stack", "-p", str(proj), "-o", str(out))
    for name in ("stack.png", "source.png", "missing.png", "provenance.csv", "manifest.json"):
        assert (out / name).exists()
    manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    assert len(manifest["inputs"]) == 16 and all("sha256" in e for e in manifest["inputs"])

    report = tmp_path / "report.json"
    verified = _run(tmp_path, "verify", "-p", str(proj),
                    "--truth", str(scene / "truth_stack.png"),
                    "--truth-source", str(scene / "truth_source.npy"),
                    "--report", str(report))
    data = json.loads(report.read_text(encoding="utf-8"))
    assert data["outside_max_diff"] == 0      # 线外零误改
    assert data["source_mismatch"] == 0        # 线外来源与真值一致
    assert data["missing_pixels"] == 0

    # --from-meta 路径也要能自动生成同样有效的遮罩。
    proj2 = tmp_path / "proj2.json"
    _run(tmp_path, "init", "-p", str(proj2), "--glob", str(scene / "frames" / "f*.png"))
    _run(tmp_path, "mask", "add", "-p", str(proj2), "--from-meta", str(scene / "meta.json"))
    out2 = tmp_path / "out2"
    _run(tmp_path, "stack", "-p", str(proj2), "-o", str(out2))
    assert (out2 / "stack.png").read_bytes() == (out / "stack.png").read_bytes()


def test_mask_add_from_meta_and_clear(tmp_path):
    scene = tmp_path / "scene"
    meta = generate_dataset(str(scene), width=64, height=48, n_frames=12, n_stars=4)
    proj_path = tmp_path / "p.json"
    _run(tmp_path, "init", "-p", str(proj_path), "--glob", str(scene / "frames" / "f*.png"))
    _run(tmp_path, "mask", "add", "-p", str(proj_path), "--from-meta", str(scene / "meta.json"))
    proj = load_project(proj_path)
    assert len(proj["exclusions"]) == 2
    _run(tmp_path, "mask", "clear", "-p", str(proj_path))
    assert load_project(proj_path)["exclusions"] == {}
