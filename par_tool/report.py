"""把全流程结果汇总成单文件 HTML 报告(图片以相对路径引用)。"""

from __future__ import annotations

import html
import json
from pathlib import Path

_CSS = """
body{font-family:-apple-system,'PingFang SC','Segoe UI',sans-serif;margin:24px;color:#1c2330;background:#f6f7f9}
h1{font-size:22px} h2{font-size:17px;margin-top:34px;border-bottom:2px solid #ccd3dd;padding-bottom:6px}
h3{font-size:14px;margin:18px 0 8px}
.card{background:#fff;border:1px solid #d8dde5;border-radius:10px;padding:16px;margin:14px 0}
table{border-collapse:collapse;width:100%;font-size:13px} td,th{border:1px solid #d8dde5;padding:6px 9px;text-align:left}
th{background:#eef1f5}
pre{background:#1e2430;color:#d7dce5;padding:12px;border-radius:8px;font-size:12px;overflow-x:auto;white-space:pre-wrap}
.ok{color:#0a7d33;font-weight:600}.bad{color:#c0271f;font-weight:600}
img{max-width:100%;border:1px solid #c6ccd6;border-radius:6px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.pill{display:inline-block;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:600}
.pill.ok{background:#d9f2e3}.pill.bad{background:#fbe0de}
"""


def _checks_rows(checks: list[dict]) -> str:
    rows = []
    for c in checks:
        badge = '<span class="pill ok">PASS</span>' if c["ok"] else '<span class="pill bad">FAIL</span>'
        rows.append(
            f"<tr><td>{html.escape(c['name'])}</td><td>{badge}</td>"
            f"<td>{html.escape(c['detail'])}</td></tr>"
        )
    return "".join(rows)


def build_report(results: list[dict], out_html: str | Path) -> Path:
    """results: run_all 产出的记录列表(每条对应一个样片)。"""
    out_html = Path(out_html)
    parts = [
        "<!doctype html><html lang='zh'><meta charset='utf-8'>",
        f"<title>PAR 核对与规范化报告</title><style>{_CSS}</style>",
        "<h1>像素宽高比(PAR/SAR)核对与规范化报告</h1>",
    ]

    total = sum(len(r["verify"]["checks"]) for r in results)
    passed = sum(1 for r in results for c in r["verify"]["checks"] if c["ok"])
    all_ok = all(r["verify"]["passed"] for r in results)
    summary = "全部通过" if all_ok else "存在失败项"
    parts.append(
        f"<p>样片 {len(results)} 条, 核对项 {passed}/{total} 通过 — "
        f"<b class='{'ok' if all_ok else 'bad'}'>{summary}</b></p>"
    )

    for r in results:
        spec = r["spec"]
        gd = r["probe"]["geometry"]
        plan = r["plan"]
        parts.append("<div class='card'>")
        parts.append(
            f"<h2>{html.escape(r['name'])} "
            f"<span class='pill {'ok' if r['verify']['passed'] else 'bad'}'>"
            f"{'PASS' if r['verify']['passed'] else 'FAIL'}</span></h2>"
        )
        sar_text = "缺失→默认1:1" if gd["sar"] is None or gd["sar"] == "None" else str(gd["sar"])
        parts.append(
            "<table><tr><th>存储像素</th><th>SAR 标记</th><th>显示尺寸(精确)</th>"
            "<th>规范化输出(偶数)</th><th>DAR 误差</th><th>帧数</th></tr><tr>"
            f"<td>{gd['width']}x{gd['height']}</td>"
            f"<td>{sar_text}</td>"
            f"<td>{plan['exact_width']:.4f} x {plan['exact_height']:.4f}</td>"
            f"<td>{plan['out_width']}x{plan['out_height']}</td>"
            f"<td>{plan['sar_error_abs_pct']:.4f}%</td>"
            f"<td>{r['probe']['frame_count']}</td></tr></table>"
        )
        parts.append("<h3>探测结果</h3><pre>" + html.escape(r["probe_text"]) + "</pre>")
        parts.append("<h3>偶数取整依据</h3><pre>" + html.escape(plan["explain"]) + "</pre>")
        parts.append(f"<h3>原像素 vs 显示比例预览(第 0 帧, 绿十字为同一画面位置)</h3>")
        parts.append(f"<img src='{html.escape(r['preview_rel'])}' alt='preview'>")
        parts.append("<h3>成片回读核对</h3>")
        parts.append(
            "<table><tr><th>核对项</th><th>结果</th><th>实测细节</th></tr>"
            + _checks_rows(r["verify"]["checks"])
            + "</table>"
        )
        parts.append("</div>")

    parts.append("<h2>机器可读结果</h2><pre>")
    parts.append(html.escape(json.dumps(results, ensure_ascii=False, indent=2, default=str)))
    parts.append("</pre></html>")

    out_html.write_text("".join(parts), encoding="utf-8")
    return out_html
