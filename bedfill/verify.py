"""对生成的演示目录做端到端校验, 把六条需求变成可重复运行的检查。

用法:
    python -m bedfill.cli verify --dir artifacts/demo
返回的报告同时写入 ``<dir>/verify_report.json``; 有任何失败时进程退出码为 1。
"""
from __future__ import annotations

import csv
import json
from pathlib import Path

import numpy as np

from .report import load_json
from .wavio import read_wav_int16


def _check(checks: list[dict], cid: str, name: str, ok: bool, detail: str = "") -> bool:
    checks.append({"id": cid, "name": name, "ok": bool(ok), "detail": detail})
    return bool(ok)


def _read_or_none(path: Path):
    if not path.exists():
        return None
    return read_wav_int16(path)


def verify_demo(directory: str | Path) -> dict:
    d = Path(directory)
    checks: list[dict] = []

    manifest_path = d / "manifest.json"
    if not manifest_path.exists():
        return {
            "ok": False,
            "directory": str(d),
            "checks": [{"id": "manifest", "name": "manifest.json 存在",
                        "ok": False, "detail": str(manifest_path)}],
        }
    manifest = load_json(manifest_path)
    sr = int(manifest["sample_rate"])

    # ---------- 0. 产物齐全 ----------
    expected = [
        manifest["files"]["main_recording"],
        manifest["files"]["bed_long"],
        manifest["files"]["bed_short"],
        manifest["files"]["close_gap_recording"],
        manifest["files"]["demo_spec"],
        manifest["files"]["first_only_spec"],
        manifest["files"]["close_gap_spec"],
        manifest["main"]["outputs"]["full_filled"],
        manifest["main"]["outputs"]["full_zero_baseline"],
        manifest["main"]["outputs"]["first_filled"],
        manifest["main"]["outputs"]["first_zero_baseline"],
        manifest["close_gap"]["output"],
    ]
    missing = [f for f in expected if not (d / f).exists()]
    _check(checks, "artifacts_present", "素材/规格/输出 wav 齐全",
           not missing, f"缺少: {missing}" if missing else f"{len(expected)} 个文件都在")

    for stem in ["wind_interview_filled", "wind_interview_fill_first", "close_gap_filled"]:
        for suffix in ("_usage.json", "_diff.json", "_report.md"):
            p = d / f"{stem}{suffix}"
            if not p.exists():
                _check(checks, f"report_{stem}{suffix}", f"报告 {p.name}", False, "缺失")
            else:
                _check(checks, f"report_{stem}{suffix}", f"报告 {p.name}", True)

    src = _read_or_none(d / manifest["main"]["file"])
    first = _read_or_none(d / manifest["main"]["outputs"]["first_filled"])
    first_zero = _read_or_none(d / manifest["main"]["outputs"]["first_zero_baseline"])
    full = _read_or_none(d / manifest["main"]["outputs"]["full_filled"])
    cg_src = _read_or_none(d / manifest["close_gap"]["file"])
    cg_out = _read_or_none(d / manifest["close_gap"]["output"])

    # ---------- 需求 5: 只删第一段 -> 总样本数不变, 第二段开头位置照旧 ----------
    if src is not None and first is not None:
        src_sr, src_x = src
        f_sr, f_x = first
        _check(checks, "req5_length_unchanged",
               "补第一段后总样本数与原文件一致",
               f_x.shape[0] == src_x.shape[0] == manifest["main"]["frames"],
               f"original={src_x.shape[0]} filled={f_x.shape[0]}")
        _check(checks, "req5_sample_rate", "采样率一致", f_sr == src_sr == sr,
               f"{src_sr} / {f_sr}")

        r1 = manifest["main"]["speeches"][0]["replace_region"]
        r2 = manifest["main"]["speeches"][1]["replace_region"]
        r10, r11 = r1
        r20, r21 = r2

        # 第二段整个替换区 (本次未选中) 必须与原文件逐样本相同, 位置也不变。
        seg2_same = np.array_equal(f_x[r20:r21], src_x[r20:r21])
        _check(checks, "req5_second_speech_identical",
               "第二段模拟说话在输出中与原文件逐样本一致 (开头位置不变)",
               seg2_same,
               f"第二段区间 [{r20},{r21}); "
               f"差异样本帧数={int(np.any(f_x[r20:r21] != src_x[r20:r21], axis=1).sum())}")

        # 除第一段替换区外, 其余所有帧 (含第二段、风、头尾) 都必须原样。
        outside = np.ones(src_x.shape[0], dtype=bool)
        outside[r10:r11] = False
        outside_same = np.array_equal(f_x[outside], src_x[outside])
        _check(checks, "req5_outside_region1_identical",
               "第一段替换区之外全部样本逐样本不变",
               outside_same,
               f"保护区帧数={int(outside.sum())}")

        # 接缝比直接填零平顺: 名义接缝跳变严格小于零填基线。
        diff_report = load_json(d / "wind_interview_fill_first_diff.json")
        smoother = True
        details = []
        for rpt in diff_report["regions"]:
            for s in rpt["seams"]:
                ok = s["filled_bed"]["max_abs_delta"] < s["zero_fill"]["max_abs_delta"]
                smoother &= ok
                details.append(
                    f"{rpt['id']}.{s['side']}: 补底声={s['filled_bed']['max_abs_delta']} "
                    f"原={s['original']['max_abs_delta']} 零填={s['zero_fill']['max_abs_delta']}"
                )
        _check(checks, "req5_seam_smoother_than_zero",
               "两处接缝跳变均严格小于直接填零",
               smoother and first_zero is not None, "; ".join(details))

        # 顺手核对零填基线本身确实只在第一段区内为 0。
        if first_zero is not None:
            z_sr, z_x = first_zero
            z_expected = src_x.copy()
            z_expected[r10:r11] = 0
            _check(checks, "baseline_zero_correct",
                   "零填对照 wav 只把第一段区置零",
                   np.array_equal(z_x, z_expected), "")

    # ---------- 需求 2/4: usage 映射自洽, 纯底声中段与参考逐帧一致 ----------
    for stem, wav_name in [
        ("wind_interview_filled", manifest["main"]["outputs"]["full_filled"]),
        ("wind_interview_fill_first", manifest["main"]["outputs"]["first_filled"]),
        ("close_gap_filled", manifest["close_gap"]["output"]),
    ]:
        usage_p = d / f"{stem}_usage.json"
        if not usage_p.exists() or not (d / wav_name).exists():
            continue
        usage = load_json(usage_p)
        out_sr, out_x = read_wav_int16(d / wav_name)
        ref_cache: dict[str, np.ndarray] = {}
        mapping_ok = True
        mapping_detail = []
        for rpt in usage["regions"]:
            L = rpt["length_samples"]
            # pieces 覆盖 [0,L) 且连续
            pieces = rpt["pieces"]
            cover_ok = pieces[0]["dest_start"] == 0 and pieces[-1]["dest_end"] == L
            for a, b in zip(pieces, pieces[1:]):
                cover_ok &= a["dest_end"] == b["dest_start"]
            # 源区间不越界, 并按 pieces 重建底声
            bed = np.empty((L, 2), dtype=np.int16)
            for p in pieces:
                rp = Path(p["ref_path"])
                if rp not in ref_cache:
                    ref_cache[rp] = read_wav_int16(rp)[1]
                rx = ref_cache[rp]
                if p["ref_start"] < 0 or p["ref_end"] > rx.shape[0]:
                    cover_ok = False
                    mapping_detail.append(f"{rpt['id']} piece {p['seq']} 源区间越界")
                bed[p["dest_start"]:p["dest_end"]] = rx[p["ref_start"]:p["ref_end"]]
            # 输出的"纯底声中段"必须与重建底声逐样本一致 (左右声道成对)。
            fi = rpt["fade_in_samples_actual"]
            fo = rpt["fade_out_samples_actual"]
            r0 = rpt["start_sample"]
            mid = out_x[r0 + fi:r0 + L - fo]
            bed_mid = bed[fi:L - fo]
            mid_ok = mid.shape == bed_mid.shape and np.array_equal(mid, bed_mid)
            # 左右关系: 重建底声始终是 2 声道且来自同一次成对切片。
            stereo_ok = bed.shape[1] == 2
            mapping_ok &= cover_ok and mid_ok and stereo_ok
            mapping_detail.append(
                f"{rpt['id']}: pieces={len(pieces)} 覆盖={cover_ok} "
                f"中段逐帧一致={mid_ok} (中段 {mid.shape[0]} 帧)"
            )
        _check(checks, f"usage_mapping_{stem}",
               f"{stem}: 参考区间映射连续/不越界, 纯底声段与参考(含左右)逐样本一致",
               mapping_ok, "; ".join(mapping_detail))

    # ---------- 需求 6: 近距双区中间 48 帧逐样本完全一样 ----------
    if cg_src is not None and cg_out is not None:
        cg_sr, cg_x = cg_src
        co_sr, co_x = cg_out
        g0, g1 = manifest["close_gap"]["protected_gap"]
        ga = manifest["close_gap"]["regions"]["gap_A"]
        gb = manifest["close_gap"]["regions"]["gap_B"]
        gap_same = np.array_equal(co_x[g0:g1], cg_x[g0:g1])
        _check(checks, "req6_gap48_sample_exact",
               f"两个近距替换区之间的 {g1 - g0} 个未选中样本逐个与原文件相同 (内容+位置)",
               gap_same,
               f"gap=[{g0},{g1}); 逐帧差异数="
               f"{int(np.any(co_x[g0:g1] != cg_x[g0:g1], axis=1).sum())}")

        union = np.zeros(cg_x.shape[0], dtype=bool)
        union[ga[0]:ga[1]] = True
        union[gb[0]:gb[1]] = True
        outside_union_same = np.array_equal(co_x[~union], cg_x[~union])
        _check(checks, "req6_all_outside_regions_identical",
               "近距对照中两个替换区并集之外的全部样本逐样本不变",
               outside_union_same,
               f"保护区外帧数={int((~union).sum())}")

        # CSV 逐行核对
        csv_path = d / "close_gap_gap_compare.csv"
        csv_ok = False
        csv_detail = ""
        if csv_path.exists():
            rows = list(csv.DictReader(csv_path.open(encoding="utf-8")))
            if len(rows) == g1 - g0:
                bad = 0
                for row, i in zip(rows, range(g0, g1)):
                    expect = (
                        int(cg_x[i, 0]), int(cg_x[i, 1]),
                        int(co_x[i, 0]), int(co_x[i, 1]),
                    )
                    got = (int(row["orig_left"]), int(row["orig_right"]),
                           int(row["filled_left"]), int(row["filled_right"]))
                    if got != expect or row["identical"] != "true":
                        bad += 1
                csv_ok = bad == 0 and all(r["identical"] == "true" for r in rows)
                csv_detail = f"CSV {len(rows)} 行, 不一致 {bad} 行"
            else:
                csv_detail = f"CSV 行数 {len(rows)} != {g1 - g0}"
        _check(checks, "req6_gap_csv_per_sample",
               "close_gap_gap_compare.csv 每行与 wav 解码值一致且 identical=true",
               csv_ok, csv_detail)

        # diff 报告里实际改动游程必须恰好落在 A/B 两个区内
        cg_diff = load_json(d / "close_gap_filled_diff.json")
        runs_ok = cg_diff["all_changes_inside_allowed_ranges"]
        run_summary = [f"[{r['start']},{r['end']})" for r in cg_diff["actual_changed_runs"]]
        _check(checks, "req6_changed_runs_confined",
               "近距对照的实际改动游程全部落在 A/B 替换区内 (没有溢到中间 48 帧)",
               runs_ok, f"改动游程: {run_summary}")

    ok = all(c["ok"] for c in checks)
    report = {"ok": ok, "directory": str(d), "checks": checks}
    (d / "verify_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return report
