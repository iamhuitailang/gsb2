#!/usr/bin/env python3
"""样片复查：对 samples/ 下的片子跑默认参数检测，与 expected.json 比对。

用法: python3 tools/check_samples.py [samples目录]
每个预期区间需在检测结果中找到重叠≥50% 的区间（容差 0.5s）；
预期为空的类型若检出也会列出并判失败。
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import qc_core  # noqa: E402

TOL = 0.5


def match(s, e, got):
    return any(abs(s - g[0]) <= TOL and abs(e - g[1]) <= TOL for g in got)


def main():
    d = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "samples")
    with open(os.path.join(d, "expected.json"), encoding="utf-8") as f:
        expected = json.load(f)
    ok = True
    for name, kinds in expected.items():
        path = os.path.join(d, name)
        meta = qc_core.probe(path)
        if meta is None:
            print(f"✗ {name}: 无法探测"); ok = False; continue
        intervals, errors = qc_core.detect(path, qc_core.DEFAULT_PARAMS, meta)
        errs = {k: v for k, v in errors.items() if v != "no_audio_stream"}
        if errs:
            print(f"✗ {name}: 分析失败 {list(errs)}"); ok = False; continue
        print(f"{name}  (时长 {meta['duration']}s, {meta['channels']}ch)")
        for kind, exp_list in kinds.items():
            got = intervals[kind]
            for s, e in exp_list:
                if match(s, e, got):
                    print(f"  ✓ {kind} [{s}, {e}] 命中")
                else:
                    print(f"  ✗ {kind} [{s}, {e}] 未命中，实际 {got}"); ok = False
            if not exp_list and got:
                print(f"  ✗ {kind} 预期无异常，实际 {got}"); ok = False
            elif not exp_list:
                print(f"  ✓ {kind} 无异常（符合预期）")
    print("\n全部通过 ✅" if ok else "\n存在不一致 ❌")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
