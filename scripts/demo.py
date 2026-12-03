#!/usr/bin/env python3
"""端到端演示：缩微胶片接头重拍的版本化查询接口（虚构数据 CE-46875）。

一条命令走完题面五条要求的完整闭环：

  场景 1  按卷+帧 / 按册+页查询，帧号段映射、缺段保留帧位与旧抄找号
  场景 2  第3页两份副本，按 B1 当时确认的首选顺序返回，另一份可追踪
  场景 3  补录卷首重拍更正：先预览受影响页，一次确认才发布 B2；
          旧批注索引用户用 batch=B1 仍取回 R1:F09 原记录
  场景 4  两个互相冲突的更正：后提交者确认时收到 409 冲突报告，
          能看到第3页已被甲在 B2 改过；矛盾线索作为 conflict 持久保留
  场景 5  关闭进程后，用全新 Python 进程（CLI）按 B1/B2 复核首选与缺页记录
  场景 6  另起本机 HTTP 服务进程，经真实 HTTP 接口复核 B1/B2

退出码 0 表示全部断言通过。用法：python3 scripts/demo.py
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from film.service import FilmService  # noqa: E402
from film.state import ConflictError  # noqa: E402
from film import seed  # noqa: E402

DB_PATH = ROOT / "tmp" / "demo-film.db"
SERVER_LOG = ROOT / "tmp" / "demo-server.log"

PASS = 0
FAIL = 0


def hr(title: str) -> None:
    print("\n" + "━" * 78)
    print(f"  {title}")
    print("━" * 78)


def info(text: str) -> None:
    print(f"  {text}")


def check(cond: bool, label: str, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ✔ 通过：{label}")
    else:
        FAIL += 1
        print(f"  ✘ 失败：{label}" + (f"\n        详情：{detail}" if detail else ""))


def j(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, indent=2)


C1_OPS = [
    {
        "type": "mark_frame_missing",
        "reel_id": seed.REEL_R1,
        "frame": 9,
        "reason": "卷尾接头重拍帧 R1:F09 复核判缺（演示新版结论）",
    },
    {
        "type": "set_preference",
        "book_id": seed.BOOK_ID,
        "page": 3,
        "order": [seed.COPY_R2F1, seed.COPY_R1F9],
    },
]

C2_OPS = [
    {
        "type": "mark_frame_missing",
        "reel_id": seed.REEL_R2,
        "frame": 1,
        "reason": "乙核对旧批注索引后认为 R2:F01 疑为接头串页重复",
    },
    {
        "type": "set_preference",
        "book_id": seed.BOOK_ID,
        "page": 3,
        "order": [seed.COPY_R1F9, seed.COPY_R2F1],
    },
]


def run_cli_json(*args: str) -> dict:
    env = dict(os.environ, PYTHONPATH=str(ROOT))
    proc = subprocess.run(
        [sys.executable, "-m", "film.cli", "--db", str(DB_PATH), *args],
        cwd=str(ROOT), env=env, capture_output=True, text=True, timeout=60,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"CLI 失败：{' '.join(args)}\n{proc.stderr}\n{proc.stdout}")
    return json.loads(proc.stdout)


def http_get(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=10) as resp:  # noqa: S310 (本机演示)
        return json.loads(resp.read().decode("utf-8"))


def main() -> int:
    print("=" * 78)
    print("  缩微胶片卷间接头重拍 · 本机查询接口端到端演示")
    print("  全部册号/卷号/帧号/抄找编号均为虚构：CE-46875 / R1 / R2")
    print(f"  演示数据库（每次重建）：{DB_PATH.relative_to(ROOT)}")
    print("=" * 78)

    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(DB_PATH) + suffix)
        if p.exists():
            p.unlink()

    svc = FilmService(db_path=str(DB_PATH))

    # ----------------------------------------------------------- 场景 1
    hr("场景 1 ｜ 需求1：固定帧号段映射连续册页；缺段保留帧位；两种查法")
    f9_b1 = svc.frame_lookup(seed.REEL_R1, 9, "B1")
    info(f"按卷+帧查 R1:帧9 @B1 → 段 {f9_b1['segment']['segment_id']}，"
         f"对应第 {f9_b1['page']} 页，状态={f9_b1['frame_status']}，"
         f"旧抄找号={f9_b1['legacy_code']}")
    check(f9_b1["page"] == 3, "题面锚点：第一卷帧9 对应第 3 页", j(f9_b1))
    check(f9_b1["frame_status"] == "present", "B1 公布版中 R1:F09 为可读帧")

    f1_b1 = svc.frame_lookup(seed.REEL_R2, 1, "B1")
    info(f"按卷+帧查 R2:帧1 @B1 → 段 {f1_b1['segment']['segment_id']}，"
         f"对应第 {f1_b1['page']} 页，旧抄找号={f1_b1['legacy_code']}")
    check(f1_b1["page"] == 3, "题面锚点：第二卷帧1 同时对应第 3 页（同一张纸）", j(f1_b1))

    f5_b1 = svc.frame_lookup(seed.REEL_R1, 5, "B1")
    info(f"按卷+帧查 R1:帧5 @B1 → 属缺段 {f5_b1['segment']['segment_id']}"
         f"（帧3–8→页3–8），状态={f5_b1['frame_status']}，"
         f"帧位保留，旧抄找号={f5_b1['legacy_code']}")
    check(f5_b1["frame_status"] == "missing", "缺段帧 R1:F05 标记为缺失")
    check(f5_b1["page"] == 5 and f5_b1["legacy_code"] == "CZ-46875/R1/F05",
          "缺帧仍能推算册页并保留旧抄找编号")

    p5_b1 = svc.page_lookup(seed.BOOK_ID, 5, "B1")
    miss_labels = {m["frame_label"] for m in p5_b1["missing_frame_reservations"]}
    info(f"按册+页查 CE-46875 第5页 @B1 → 缺帧保留位 {sorted(miss_labels)}")
    check("R1:F05" in miss_labels, "按册+页也能查到缺段保留帧位 R1:F05")

    # ----------------------------------------------------------- 场景 2
    hr("场景 2 ｜ 需求2：同一页两份副本，按当时确认的首选顺序返回，另一份可追踪")
    p3_b1 = svc.page_lookup(seed.BOOK_ID, 3, "B1")
    order_b1 = [c["copy_id"] for c in p3_b1["copies"]]
    info("B1 第3页副本顺序：")
    for c in p3_b1["copies"]:
        info(f"  rank{c['rank']} {c['frame_label']} {c['copy_id']} "
             f"旧抄找号={c['legacy_code']} [{c['frame_status']}]")
    check(p3_b1["copy_count"] == 2, "第3页恰有两份副本（R1:F09 与 R2:F01）", j(order_b1))
    check(p3_b1["preferred"]["copy_id"] == seed.COPY_R1F9,
          "公布版 B1 首选第一卷 R1:F09")
    check(p3_b1["other_copies"][0]["copy_id"] == seed.COPY_R2F1,
          "响应中可追到另一份 R2:F01")

    # ----------------------------------------------------------- 场景 3
    hr("场景 3 ｜ 需求3+5：补录卷首重拍先预览受影响页，一次确认才改首选；旧批次不变")
    corr1 = svc.create_correction(
        submitter=seed.SUBMITTER_A,
        title=seed.CORRECTION_C1_TITLE,
        ops=C1_OPS,
        base_batch_id="B1",
    )
    pv = corr1["preview"]
    info(f"更正单 {corr1['correction_id']} 已生成预览（状态 previewed，未发布）")
    for p in pv["affected_pages"]:
        info(f"  受影响页 {p['book_id']} 第{p['page']}页：")
        for line in p["lines"]:
            info(f"    · {line}")
    check(pv["affected_page_keys"] == ["CE-46875:3"], "预览精确指出受影响页只有第3页")

    head_before = svc.health()["head_batch"]
    p3_head_before = svc.page_lookup(seed.BOOK_ID, 3, "head")
    check(head_before == "B1", "预览后当前头批次仍是 B1（预览不改公布版）", head_before)
    check(p3_head_before["preferred"]["copy_id"] == seed.COPY_R1F9,
          "预览期间 head 查询首选仍是 R1:F09")

    result1 = svc.confirm_correction(corr1["correction_id"])
    b2 = result1["batch"]
    info(f"一次确认完成 → 发布 {b2['batch_id']}（{b2['label']}）")
    info(f"  摘要：{b2['summary']}")
    check(b2["batch_id"] == "B2" and result1["idempotent"] is False, "确认一次即生成 B2 批次")

    p3_head_b2 = svc.page_lookup(seed.BOOK_ID, 3, "head")
    order_b2 = [c["copy_id"] for c in p3_head_b2["copies"]]
    info("B2/head 第3页副本顺序：")
    for c in p3_head_b2["copies"]:
        info(f"  rank{c['rank']} {c['frame_label']} {c['copy_id']} "
             f"[{c['frame_status']}] 首选={c['is_preferred']}")
    check(p3_head_b2["preferred"]["copy_id"] == seed.COPY_R2F1,
          "新版标记 R1:F09 缺失后，首选变为第二卷 R2:F01")
    r1f9_b2 = next(c for c in p3_head_b2["copies"] if c["copy_id"] == seed.COPY_R1F9)
    check(r1f9_b2["frame_status"] == "missing" and r1f9_b2["rank"] == 2,
          "R1:F09 记录未被抹掉：标记缺失后排第二，仍可追踪")

    # 旧批注索引用户：显式按 B1 查
    p3_b1_after = svc.page_lookup(seed.BOOK_ID, 3, "B1")
    f9_b1_after = svc.frame_lookup(seed.REEL_R1, 9, "B1")
    check(p3_b1_after["preferred"]["copy_id"] == seed.COPY_R1F9,
          "用旧批次 B1 查询仍取得第一卷 R1:F09 的原记录（需求5验收点）")
    check(f9_b1_after["frame_status"] == "present",
          "B1 快照中 R1:F09 仍为当时的可读帧（旧索引对应帧不变）")
    check([c["copy_id"] for c in p3_b1_after["copies"]] == [seed.COPY_R1F9, seed.COPY_R2F1],
          "B1 的首选顺序保持 [R1F9, R2F1]")

    # 幂等：重复确认同一更正单不产生 B3
    again = svc.confirm_correction(corr1["correction_id"])
    check(again["idempotent"] is True and again["batch"]["batch_id"] == "B2",
          "重复确认同一更正单幂等返回 B2，不重复发布")

    # ----------------------------------------------------------- 场景 4
    hr("场景 4 ｜ 需求4：同时确认两个互相冲突的更正，后提交者看到哪一页已改过；冲突留存")
    corr2 = svc.create_correction(
        submitter=seed.SUBMITTER_B,
        title=seed.CORRECTION_C2_TITLE,
        ops=C2_OPS,
        base_batch_id="B1",  # 乙仍拿着旧批注索引 B1 的预览
    )
    pv2 = corr2["preview"]
    info(f"更正单 {corr2['correction_id']}（{seed.SUBMITTER_B}，基准 B1）预览其主张：")
    for p in pv2["affected_pages"]:
        for line in p["lines"]:
            info(f"    · {line}")

    conflict_report = None
    try:
        svc.confirm_correction(corr2["correction_id"])
        check(False, "冲突更正应被拒绝（409），但确认成功了")
    except ConflictError as exc:
        conflict_report = exc.report
        info("确认被拒绝，服务返回 409 冲突报告，后提交者看到：")
        info(f"  当前头批次={conflict_report['current_head']}，"
             f"重叠页={conflict_report['overlap_pages']}")
        for item in conflict_report["already_changed"]:
            info(f"  已被 {item['batch_id']}（{item['submitter']}，{item['published_at']}）改过：")
            for p in item["pages"]:
                info(f"    页 {p['book_id']} 第{p['page']}页：")
                for line in p["lines"]:
                    info(f"      - {line}")
        check(conflict_report["overlap_pages"] == ["CE-46875:3"],
              "冲突报告明确指出重叠/已改页为第3页")
        changed_batch = conflict_report["already_changed"][0]
        check(changed_batch["batch_id"] == "B2" and changed_batch["submitter"] == seed.SUBMITTER_A,
              "后提交者能看到第3页已被先提交者（甲）在 B2 改过")
        report_text = json.dumps(conflict_report, ensure_ascii=False)
        check("CP-P3-R1F9" in report_text and "CP-P3-R2F1" in report_text
              or "R1:F09" in report_text and "R2:F01" in report_text,
              "报告包含首选顺序的前后变化（R1:F09 → R2:F01）")

    corr2_fresh = svc.get_correction(corr2["correction_id"])
    conflicts = svc.list_conflicts()
    check(corr2_fresh["status"] == "conflicted", "冲突更正单状态置为 conflicted 并留存")
    check(len(conflicts) == 1 and conflicts[0]["correction_id"] == corr2["correction_id"],
          "矛盾线索写入 conflicts 记录，未被抹掉")
    check(conflicts[0]["status"] == "unresolved" and conflicts[0]["submitter"] == seed.SUBMITTER_B,
          "冲突保持 unresolved，保留乙的相反主张")
    # 已公布状态不被冲突更正污染
    check(svc.health()["head_batch"] == "B2", "冲突确认没有产生新批次，头批次仍是 B2")

    # ----------------------------------------------------------- 场景 5
    hr("场景 5 ｜ 需求4 重启：全新进程按已公布批次复核首选与缺页记录")
    svc.close()
    info(f"已关闭演示进程内的数据库连接；数据库文件：{DB_PATH}")

    batches_json = run_cli_json("batches", "--json")
    batch_ids = [b["batch_id"] for b in batches_json["batches"]]
    info(f"新进程 CLI 读到批次：{batch_ids}")
    check(batch_ids == ["B1", "B2"], "重启后 B1/B2 已公布批次仍在（持久化）")

    cli_p3_b1 = run_cli_json("page", "--book", seed.BOOK_ID, "--page", "3", "--batch", "B1", "--json")
    cli_p3_b2 = run_cli_json("page", "--book", seed.BOOK_ID, "--page", "3", "--batch", "B2", "--json")
    check(cli_p3_b1["preferred"]["copy_id"] == seed.COPY_R1F9,
          "重启后 CLI 按 B1 复核：首选仍是 R1:F09 原记录")
    check(cli_p3_b2["preferred"]["copy_id"] == seed.COPY_R2F1,
          "重启后 CLI 按 B2 复核：首选仍是 R2:F01")
    check([c["copy_id"] for c in cli_p3_b1["copies"]] == [seed.COPY_R1F9, seed.COPY_R2F1],
          "重启后 B1 两份副本与顺序完整")

    cli_f9_b1 = run_cli_json("frame", "--reel", "R1", "--frame", "9", "--batch", "B1", "--json")
    cli_f9_b2 = run_cli_json("frame", "--reel", "R1", "--frame", "9", "--batch", "B2", "--json")
    check(cli_f9_b1["page"] == 3 and cli_f9_b1["frame_status"] == "present",
          "重启后按卷+帧查 B1：R1:F09 = 第3页且可读")
    check(cli_f9_b2["frame_status"] == "missing",
          "重启后按卷+帧查 B2：R1:F09 的缺失标记仍在")

    cli_missing_b1 = run_cli_json("missing", "--batch", "B1", "--json")
    labels = {r["frame_label"] for r in cli_missing_b1["records"]}
    info(f"重启后 B1 缺帧记录 {cli_missing_b1['count']} 条：{sorted(labels)}")
    check("R1:F05" in labels and "R1:F08" in labels,
          "重启后缺段帧位 R1:F03–F08 与旧抄找编号可复核")

    cli_conflicts = run_cli_json("conflicts", "--json")
    check(len(cli_conflicts["conflicts"]) == 1
          and cli_conflicts["conflicts"][0]["status"] == "unresolved",
          "重启后冲突记录仍在（矛盾线索保留）")

    # ----------------------------------------------------------- 场景 6
    hr("场景 6 ｜ 真实本机 HTTP 接口（新起服务进程，端口自动分配）")
    SERVER_LOG.parent.mkdir(parents=True, exist_ok=True)
    log_f = SERVER_LOG.open("w", encoding="utf-8")
    server = subprocess.Popen(
        [sys.executable, "-m", "film.cli", "--db", str(DB_PATH),
         "serve", "--host", "127.0.0.1", "--port", "0"],
        cwd=str(ROOT), env=dict(os.environ, PYTHONPATH=str(ROOT)),
        stdout=subprocess.PIPE, stderr=log_f, text=True,
    )
    port = None
    try:
        ready_line = server.stdout.readline().strip()  # type: ignore[union-attr]
        info(f"服务进程输出：{ready_line}")
        if "FILM_READY" in ready_line:
            port = ready_line.split(":", 2)[-1].split()[0]
        check(port is not None, "HTTP 服务启动并报告实际端口")
        if port:
            base = f"http://127.0.0.1:{port}"
            health = http_get(f"{base}/api/health")
            check(health["ok"] and health["head_batch"] == "B2",
                  "GET /api/health 经 HTTP 返回 head=B2", j(health))
            http_b1 = http_get(f"{base}/api/books/{seed.BOOK_ID}/pages/3?batch=B1")
            http_head = http_get(f"{base}/api/books/{seed.BOOK_ID}/pages/3?batch=head")
            check(http_b1["preferred"]["frame_label"] == "R1:F09",
                  "HTTP 接口 ?batch=B1 取回第一卷原记录 R1:F09")
            check(http_head["preferred"]["frame_label"] == "R2:F01",
                  "HTTP 接口 head（B2）首选第二卷 R2:F01")
            http_frame = http_get(f"{base}/api/reels/R1/frames/9?batch=B1")
            check(http_frame["page"] == 3 and http_frame["legacy_code"] == "CZ-46875/R1/F09",
                  "HTTP 按卷+帧查询 R1:F09 → 第3页 + 旧抄找号")
            try:
                urllib.request.urlopen(
                    f"{base}/api/books/{seed.BOOK_ID}/pages/3?batch=B99", timeout=10
                )
                check(False, "不存在的批次应返回 404")
            except urllib.error.HTTPError as exc:
                check(exc.code == 404, "未知批次 B99 经 HTTP 返回 404")
    finally:
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait(timeout=10)
        log_f.close()

    # ----------------------------------------------------------- 总结
    hr("演示结论 ｜ 五条要求与实现对照")
    mapping = [
        ("要求1 帧号段/缺段保留帧位/两种查法", "film/seed.py 帧号段夹具；state.frame_view/page_view；/api/reels/.../frames 与 /api/books/.../pages；CLI frame/page/missing"),
        ("要求2 两份副本+首选顺序+可追另一份+冲突保留", "state.page_view 按批次 preferences 排序；copies/other_copies；conflicts 表留存矛盾更正"),
        ("要求3 预览受影响页→一次确认改首选；旧批次取回原帧", "service.create_correction(build_preview)；confirm_correction 发布不可变 B2 快照；?batch=B1"),
        ("要求4 冲突确认报告已改页；重启按批次复核", "service._build_conflict_report 409；SQLite batches/corrections/conflicts；场景5 新进程 CLI 复核"),
        ("要求5 固定样例 R1:F9=3页、R2:F1=3页、B1首选R1、B2首选R2、B1旧记录", "本脚本场景2/3/5/6 的硬断言；tests/ 中另有自动化用例"),
    ]
    for name, impl in mapping:
        print(f"  · {name}")
        print(f"      实现：{impl}")
    print("\n" + "=" * 78)
    if FAIL == 0:
        print(f"  全部断言通过（{PASS} 项检查）。本机接口演示成功。")
        print("  继续体验：python3 -m film.cli serve --port 8765  →  http://127.0.0.1:8765/")
        print("  自动化测试：python3 -m unittest discover -s tests -v")
        print("=" * 78)
        return 0
    print(f"  存在 {FAIL} 项失败（通过 {PASS} 项），请检查上面的 ✘ 行。")
    print("=" * 78)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
