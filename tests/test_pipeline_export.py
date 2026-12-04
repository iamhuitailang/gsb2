"""端到端：CLI demo / samples 落盘、透明 PNG 与元数据、CSV 读数。"""

import json
from pathlib import Path

import numpy as np
from PIL import Image

from lineclean.cli import main
from lineclean.export import png_has_real_alpha
from lineclean.pipeline import run_demo, run_fixed_samples


def test_run_demo_produces_real_transparent_assets(tmp_path):
    out = tmp_path / "demo"
    summary = run_demo(out)

    png = out / "02_透明底_导出.png"
    assert png.exists()
    has_alpha, size, transp_frac = png_has_real_alpha(png)
    assert has_alpha
    assert size == (960, 660)          # 与原图尺寸一致
    assert transp_frac > 0.5           # 大面积纸底/灰边被规则擦成透明
    rgba = np.asarray(Image.open(png).convert("RGBA"))
    assert rgba.shape == (660, 960, 4)
    assert rgba[..., 3].dtype == np.uint8
    # 确实留住了线：有足够多带显著 alpha 的像素
    assert int((rgba[..., 3] > 30).sum()) > 3000
    # 软边：alpha 不能只有 0/255 两档（否则就是二值抠图）
    alpha_vals = set(np.unique(rgba[..., 3]).tolist())
    soft_levels = [a for a in alpha_vals if 10 < a < 245]
    assert len(soft_levels) >= 5

    meta = json.loads((out / "02_透明底_导出.meta.json").read_text(encoding="utf-8"))
    assert meta["source_size"] == {"width": 960, "height": 660}
    assert meta["size_matches_source"] is True
    assert len(meta["refs"]) >= 7
    assert len(meta["rules"]) >= 4
    assert meta["stats"]["overlap_pixels"] > 0

    for name in ["01_彩扫原图_自带合成.png", "03_透明底棋盘预览.png",
                 "04_白底合成预览.png", "05_纯色底板_可疑标记.png",
                 "06_可疑像素_叠在彩扫上.png", "07_并排对照_彩扫vs透明.png",
                 "demo_summary.json"]:
        assert (out / name).exists(), name

    assert summary["stats"]["double_edge_pixels"] >= 0
    assert (out / "samples" / "pixel_readout_all_samples.csv").exists()
    report = json.loads((out / "samples" / "samples_report.json").read_text(encoding="utf-8"))
    assert len(report["samples"]) == 3


def test_cli_demo_entrypoint(tmp_path, capsys):
    rc = main(["demo", "--out", str(tmp_path / "cli_demo")])
    assert rc == 0
    assert (tmp_path / "cli_demo" / "02_透明底_导出.png").exists()
    out = capsys.readouterr().out
    assert "lineclean" in out


def test_run_fixed_samples_readout_and_report(tmp_path):
    out = tmp_path / "samples"
    report = run_fixed_samples(out)
    assert len(report["samples"]) == 3

    csv_path = out / "pixel_readout_all_samples.csv"
    text = csv_path.read_text(encoding="utf-8-sig")
    assert "gt_alpha_used_to_make_scan" in text
    assert "exported_alpha" in text
    lines = text.strip().splitlines()
    assert len(lines) > 160 * 160 * 2  # 三个小样逐像素

    thin = next(s for s in report["samples"] if s["key"] == "thin_line")
    assert thin["png_size"] == [160, 160]
    assert thin["size_matches_original"] is True
    assert thin["png_has_alpha"] is True
    # 三档已知细线的探针读数误差应很小
    for probe in thin["probes"]:
        if probe["name"].startswith("细线"):
            assert abs(probe["exported_alpha"] - probe["gt_alpha"]) < 0.12, probe

    sheet = out / "fixed_samples_contact_sheet.png"
    assert sheet.exists()
    assert Image.open(sheet).size[0] > 400


def test_process_arbitrary_small_image(tmp_path):
    # 一张普通小尺寸图片：白底 + 黑色软边横线 + 一块淡灰底色
    img = Image.new("RGB", (120, 80), (248, 246, 240))
    from PIL import ImageDraw, ImageFilter
    mask = Image.new("L", (120, 80), 0)
    d = ImageDraw.Draw(mask)
    d.line([(12, 40), (108, 40)], fill=255, width=3)
    mask = mask.filter(ImageFilter.GaussianBlur(0.8))
    black = Image.new("RGB", (120, 80), (20, 20, 24))
    img = Image.composite(black, img, mask)
    d2 = ImageDraw.Draw(img)
    d2.rectangle([8, 8, 34, 26], fill=(232, 230, 224))
    src = tmp_path / "small_scan.png"
    img.save(src)

    out = tmp_path / "proc"
    rc = main(["process", str(src), "--out", str(out)])
    assert rc == 0
    png = out / "small_scan_transparent.png"
    assert png.exists()
    has_alpha, size, _ = png_has_real_alpha(png)
    assert has_alpha and size == (120, 80)
    meta = json.loads((out / "small_scan_transparent.meta.json").read_text(encoding="utf-8"))
    assert meta["source_size"] == {"width": 120, "height": 80}
    assert len(meta["refs"]) == 8  # 自动建议 4 纸白 + 4 纯墨
    rgba = np.asarray(Image.open(png).convert("RGBA"))
    assert int((rgba[..., 3] > 60).sum()) > 200  # 横线被留住
