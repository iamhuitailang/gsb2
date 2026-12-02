#!/usr/bin/env python3
"""端到端演示: 需求 5 的示例 + 全部五项要求的自动化核对。

脚本会:
  1. 在临时目录启动一个真实的 ruler-api 子进程(HTTP + SQLite);
  2. 按"第 N 日"剧本(映射为 2026-01-(N) 的 ISO 日期)走完整流程;
  3. 杀掉服务进程并以同一个数据库重启, 校验两份单据与批次仍可查;
  4. 全部断言通过则退出码 0, 否则非 0。

直接运行:  python3 scripts/demo.py
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def D(n: int) -> str:
    """剧本里的"第 n 日" -> 2026-01-0n(第 1 日 = 2026-01-01)。"""
    return (date(2026, 1, 1) + timedelta(days=n - 1)).isoformat()


def free_port() -> int:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = int(sock.getsockname()[1])
    sock.close()
    return port


class ApiClient:
    def __init__(self, base: str):
        self.base = base

    def call(self, method: str, path: str, body: dict | None = None):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        req = urllib.request.Request(
            self.base + path,
            data=data,
            method=method,
            headers={"Content-Type": "application/json; charset=utf-8"},
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            try:
                payload = json.loads(exc.read().decode("utf-8"))
            except (json.JSONDecodeError, UnicodeDecodeError):
                payload = {}
            return exc.code, payload


class ServerProcess:
    def __init__(self, db_path: str, port: int, log_path: Path):
        self.db_path = db_path
        self.port = port
        self.log_path = log_path
        self.log_f = open(log_path, "wb")
        self.proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "ruler_api",
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "--db",
                db_path,
            ],
            cwd=str(ROOT),
            stdout=self.log_f,
            stderr=subprocess.STDOUT,
            env={**os.environ, "PYTHONUNBUFFERED": "1"},
        )

    def wait_ready(self, timeout: float = 20.0) -> None:
        api = ApiClient(f"http://127.0.0.1:{self.port}")
        deadline = time.time() + timeout
        while time.time() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError(f"服务进程提前退出, 见 {self.log_path}")
            try:
                status, payload = api.call("GET", "/api/health")
                if status == 200 and payload.get("status") == "ok":
                    return
            except OSError:
                pass
            time.sleep(0.25)
        raise RuntimeError(f"服务在 {timeout}s 内未就绪, 见 {self.log_path}")

    def stop(self) -> None:
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)
        self.log_f.close()

    def restart(self) -> None:
        self.stop()
        self.log_f = open(self.log_path, "ab")
        self.proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "ruler_api",
                "--host",
                "127.0.0.1",
                "--port",
                str(self.port),
                "--db",
                self.db_path,
            ],
            cwd=str(ROOT),
            stdout=self.log_f,
            stderr=subprocess.STDOUT,
            env={**os.environ, "PYTHONUNBUFFERED": "1"},
        )
        self.wait_ready()


class Report:
    def __init__(self):
        self.failures: list[str] = []
        self.passes = 0

    def check(self, name: str, condition: bool, detail: str = "") -> None:
        if condition:
            self.passes += 1
            print(f"  ✅ {name}")
        else:
            self.failures.append(f"{name} {detail}")
            print(f"  ❌ {name}  {detail}")

    def section(self, title: str) -> None:
        print(f"\n=== {title} ===")


def main() -> int:
    workdir = Path(tempfile.mkdtemp(prefix="ruler-demo-"))
    db_path = str(workdir / "rulers.db")
    log_path = workdir / "server.log"
    port = free_port()
    print(f"临时工作目录: {workdir}")
    print(f"数据库: {db_path}")

    report = Report()
    server = ServerProcess(db_path, port, log_path)
    api = ApiClient(f"http://127.0.0.1:{port}")

    doc1_no = doc2_no = None
    r1_id = r0_id = None
    cb_main = cb_a = cb_b = None
    try:
        server.wait_ready()
        report.check("服务健康检查", True)

        # ---- 1. 建尺 + 基础刻度: 第1~10日系数2 -------------------------
        report.section("1. 建尺并录入基础刻度(第1-10日, 系数2)")
        st, resp = api.call("POST", "/api/rulers", {"id": "demo-ruler", "name": "实验课虚拟标尺(示例)"})
        report.check("创建尺子 demo-ruler", st == 201 and resp["ruler"]["id"] == "demo-ruler", f"status={st}")

        st, resp = api.call(
            "POST",
            "/api/rulers/demo-ruler/segments",
            {"valid_from": D(1), "valid_to": D(10), "coefficient": 2, "known_on": D(1)},
        )
        base_seg = resp["segments"][0] if st == 201 else {}
        report.check(
            "基础刻度生效(第1-10日 ×2), 尺子版本=1",
            st == 201 and resp["batch"]["status"] == "applied"
            and resp["applied_version"] == 1
            and base_seg["coefficient"] == 2,
            f"status={st} resp={json.dumps(resp, ensure_ascii=False)[:300]}",
        )
        base_seg_id = base_seg.get("id")

        # ---- 2. 原读数: 第5日测到 10 -----------------------------------
        report.section("2. 录入第5日原读数 10")
        st, resp = api.call(
            "POST",
            "/api/readings",
            {"ruler_id": "demo-ruler", "raw_value": 10, "measured_on": D(5), "recorded_on": D(5),
             "note": "第5日原读数(剧本)"},
        )
        r1 = resp.get("reading", {})
        r1_id = r1.get("id")
        report.check("读数已保存并按当前刻度解释为 20", st == 201 and r1["interpretation"]["value"] == 20,
                     f"status={st}")

        # 需求1 的另一半: 测量日无刻度 -> 原值 + 未校准, 以后补刻度可重算
        st, resp = api.call(
            "POST",
            "/api/readings",
            {"ruler_id": "demo-ruler", "raw_value": 5, "measured_on": D(12), "recorded_on": D(12)},
        )
        r0 = resp.get("reading", {})
        r0_id = r0.get("id")
        report.check(
            "第12日暂无刻度: 保存原值 5 且状态 uncalibrated",
            st == 201 and r0["interpretation"]["status"] == "uncalibrated"
            and r0["interpretation"]["value"] == 5 and r0["interpretation"]["coefficient"] is None,
            f"resp={json.dumps(r0.get('interpretation'), ensure_ascii=False)}",
        )

        # ---- 3. 第7日知悉视图: 更正还没录入 -> 20 -----------------------
        report.section("3. 按知悉日期回看: 第7日视图(系数2 -> 20)")
        st, resp = api.call(
            "GET",
            f"/api/rulers/demo-ruler/resolve?measured_on={D(5)}&known_on={D(7)}&raw_value=10",
        )
        v7 = resp
        report.check(
            "第7日知悉: 第5日系数=2, 读数=20",
            st == 200 and v7["coefficient"] == 2 and v7["value"] == 20
            and v7["source_segment_id"] == base_seg_id,
            f"resp={json.dumps(v7, ensure_ascii=False)}",
        )

        # ---- 4. 第7日签发旧单(快照当时采用的刻度) -----------------------
        report.section("4. 第7日签发单据 DOC-...0001 (冻结 20)")
        st, resp = api.call("POST", f"/api/readings/{r1_id}/documents", {"issued_on": D(7)})
        doc1 = resp.get("document", {})
        doc1_no = doc1.get("doc_no")
        report.check(
            "旧单编号 DOC-20260107-0001, 内容=20 且快照基础刻度",
            st == 201 and doc1_no == "DOC-20260107-0001" and doc1["value"] == 20
            and doc1["snapshot"]["used_segment"]["segment_id"] == base_seg_id
            and doc1["snapshot"]["used_segment"]["coefficient"] == "2",
            f"status={st} doc={json.dumps(doc1, ensure_ascii=False)[:400]}",
        )

        # ---- 5. 更正预览: 第8日录入, 追溯第4-6日系数3 ------------------
        report.section("5. 更正批次预览(追溯第4-6日 ×3, 第8日知悉)")
        correction_item = {"valid_from": D(4), "valid_to": D(6), "coefficient": 3, "known_on": D(8)}
        st, resp = api.call(
            "POST",
            "/api/rulers/demo-ruler/corrections/preview",
            {"base_version": 1, "items": [correction_item]},
        )
        pv = resp.get("preview", {})
        affected = {a["reading_id"]: a for a in pv.get("affected_readings", [])}
        a1 = affected.get(r1_id)
        intervals = [(i["valid_from"], i["valid_to"], i["coefficient"]) for i in pv.get("after_intervals", [])]
        boundary_dates = {b["date"] for b in pv.get("boundaries", [])}
        report.check(
            "预览命中第5日读数: 20 -> 30, changed=true",
            st == 200 and a1 is not None and a1["before"]["value"] == 20
            and a1["after"]["value"] == 30 and a1["changed"] is True,
            f"affected={json.dumps(pv.get('affected_readings'), ensure_ascii=False)[:500]}",
        )
        report.check(
            "折叠后时间线切成三段: 1-3日×2 / 4-6日×3 / 7-10日×2(两边仍沿原值)",
            intervals == [(D(1), D(3), 2), (D(4), D(6), 3), (D(7), D(10), 2)],
            f"intervals={intervals}",
        )
        report.check(
            "中间边界为第4日(生效)与第7日(校正段结束次日恢复)",
            {D(4), D(7)} <= boundary_dates,
            f"boundaries={boundary_dates}",
        )
        retained = {(p["valid_from"], p["valid_to"]) for p in pv.get("retained_pieces", [])}
        report.check(
            "旧区间被盖两边的残留段可查: 1-3日 与 7-10日",
            (D(1), D(3)) in retained and (D(7), D(10)) in retained,
            f"retained={retained}",
        )

        # ---- 6. 建批次并确认, 同批生效 ---------------------------------
        report.section("6. 提交批次并确认(原子生效)")
        st, resp = api.call(
            "POST",
            "/api/rulers/demo-ruler/correction-batches",
            {"base_version": 1, "items": [correction_item]},
        )
        cb_main = resp.get("batch", {}).get("id")
        report.check("批次已创建为 pending", st == 201 and bool(cb_main), f"status={st}")

        st, resp = api.call("POST", f"/api/correction-batches/{cb_main}/confirm")
        report.check(
            "确认后批次 applied, 尺子版本推进到 2, 生效后读数=30",
            st == 200 and resp["batch"]["status"] == "applied"
            and resp["applied_version"] == 2
            and any(t["reading_id"] == r1_id and t["interpretation"]["value"] == 30
                    for t in resp["affected_readings"]),
            f"status={st} resp={json.dumps(resp, ensure_ascii=False)[:400]}",
        )

        # ---- 7. 三个时间视角 -------------------------------------------
        report.section("7. 同一原读数在不同知悉日的解释")
        st, v7b = api.call("GET", f"/api/rulers/demo-ruler/resolve?measured_on={D(5)}&known_on={D(7)}&raw_value=10")
        st2, v8 = api.call("GET", f"/api/rulers/demo-ruler/resolve?measured_on={D(5)}&known_on={D(8)}&raw_value=10")
        st3, rd_now = api.call("GET", f"/api/readings/{r1_id}")
        st4, interp8 = api.call("GET", f"/api/readings/{r1_id}/interpretation?known_on={D(8)}")
        st5, interp7 = api.call("GET", f"/api/readings/{r1_id}/interpretation?known_on={D(7)}")
        report.check("第7日视图仍是 20(更正第8日才知悉)", v7b["coefficient"] == 2 and v7b["value"] == 20,
                     json.dumps(v7b, ensure_ascii=False))
        report.check("第8日视图为 30(追溯更正可见)", v8["coefficient"] == 3 and v8["value"] == 30,
                     json.dumps(v8, ensure_ascii=False))
        report.check("目前认可值为 30", rd_now["reading"]["interpretation"]["value"] == 30,
                     json.dumps(rd_now["reading"]["interpretation"], ensure_ascii=False))
        report.check("读数解释接口: 知悉至第8日=30 / 第7日=20",
                     interp8["interpretation"]["value"] == 30 and interp7["interpretation"]["value"] == 20, "")

        # ---- 8. 补刻度让先前未校准的第12日读数重算 ----------------------
        report.section("8. 给第12日补刻度(11-14日 ×4), 原未校准读数重算为 20")
        st, resp = api.call(
            "POST",
            "/api/rulers/demo-ruler/segments",
            {"valid_from": D(11), "valid_to": D(14), "coefficient": 4, "known_on": D(12)},
        )
        st, r0_now = api.call("GET", f"/api/readings/{r0_id}")
        report.check(
            "第12日读数现在按 ×4 解释为 20(原值 5 未变)",
            r0_now["reading"]["interpretation"]["status"] == "calibrated"
            and r0_now["reading"]["raw_value"] == 5
            and r0_now["reading"]["interpretation"]["value"] == 20,
            json.dumps(r0_now["reading"]["interpretation"], ensure_ascii=False),
        )

        # ---- 9. 重新签发: 新单标出新值与旧值 ----------------------------
        report.section("9. 重新签发: 新单 DOC-20260108-0002 标注 20 -> 30")
        st, resp = api.call("POST", f"/api/readings/{r1_id}/documents", {"issued_on": D(8)})
        doc2 = resp.get("document", {})
        doc2_no = doc2.get("doc_no")
        report.check(
            "新单编号 DOC-20260108-0002 且内容=30",
            st == 201 and doc2_no == "DOC-20260108-0002" and doc2["value"] == 30,
            f"status={st} doc={json.dumps(doc2, ensure_ascii=False)[:400]}",
        )
        report.check(
            "新单 change 记录旧单号/旧值20 与新值30, 且 reissue_of 指向旧单",
            doc2.get("reissue_of") == doc1_no
            and doc2.get("change", {}).get("previous_doc_no") == doc1_no
            and doc2["change"]["previous_value"] == "20"
            and doc2["change"]["new_value"] == "30"
            and doc2["change"]["delta"] == "10",
            json.dumps(doc2.get("change"), ensure_ascii=False),
        )

        # ---- 10. 并发重叠更正: 同旧版本两组, 只一组生效 -----------------
        report.section("10. 两人基于同一旧版本提交重叠更正(冲突)")
        st, resp = api.call("POST", "/api/rulers", {"id": "race-ruler", "name": "并发冲突尺"})
        report.check("创建 race-ruler", st == 201, f"status={st}")
        api.call("POST", "/api/rulers/race-ruler/segments",
                 {"valid_from": D(1), "valid_to": D(10), "coefficient": 2, "known_on": D(1)})
        overlap_item_a = {"valid_from": D(4), "valid_to": D(6), "coefficient": 3, "known_on": D(8)}
        overlap_item_b = {"valid_from": D(5), "valid_to": D(7), "coefficient": 5, "known_on": D(9)}
        st, resp_a = api.call("POST", "/api/rulers/race-ruler/correction-batches",
                              {"base_version": 1, "items": [overlap_item_a]})
        cb_a = resp_a["batch"]["id"]
        st, resp_b = api.call("POST", "/api/rulers/race-ruler/correction-batches",
                              {"base_version": 1, "items": [overlap_item_b]})
        cb_b = resp_b["batch"]["id"]
        report.check("两个批次都基于版本1创建(pending)", bool(cb_a) and bool(cb_b), "")

        st, confirm_a = api.call("POST", f"/api/correction-batches/{cb_a}/confirm")
        report.check("A 组先确认: 生效", st == 200 and confirm_a["batch"]["status"] == "applied",
                     f"status={st}")

        st, confirm_b = api.call("POST", f"/api/correction-batches/{cb_b}/confirm")
        err_details = confirm_b.get("error", {}).get("details", {})
        conflict_ranges = err_details.get("conflict_ranges") or err_details.get("batch", {}).get("conflict", {}).get("conflict_ranges")
        report.check(
            "B 组后确认: 409 冲突, 批次落库为 conflicted",
            st == 409 and confirm_b.get("error", {}).get("code") == "batch_conflict"
            and err_details.get("batch", {}).get("status") == "conflicted",
            f"status={st} body={json.dumps(confirm_b, ensure_ascii=False)[:500]}",
        )
        report.check(
            "B 可看冲突范围: 2026-01-05 至 2026-01-06(A[4-6] 与 B[5-7] 交集)",
            bool(conflict_ranges) and conflict_ranges[0]["valid_from"] == D(5)
            and conflict_ranges[0]["valid_to"] == D(6),
            json.dumps(conflict_ranges, ensure_ascii=False),
        )
        st, batch_b_get = api.call("GET", f"/api/correction-batches/{cb_b}")
        stored_conflict = batch_b_get["batch"].get("conflict") or {}
        report.check(
            "重启前直接查询 B 批次仍能读到冲突范围",
            stored_conflict.get("conflict_ranges", [{}])[0].get("valid_from") == D(5)
            and stored_conflict["conflict_ranges"][0]["valid_to"] == D(6),
            json.dumps(stored_conflict, ensure_ascii=False)[:400],
        )
        st, rv_d5 = api.call("GET", f"/api/rulers/race-ruler/resolve?measured_on={D(5)}&known_on={D(10)}")
        st, rv_d7 = api.call("GET", f"/api/rulers/race-ruler/resolve?measured_on={D(7)}&known_on={D(10)}")
        report.check(
            "冲突组 B 的刻度未生效: 第5日仍按 A 的 ×3; 第7日仍按基础 ×2",
            rv_d5["coefficient"] == 3 and rv_d7["coefficient"] == 2,
            f"d5={rv_d5.get('coefficient')} d7={rv_d7.get('coefficient')}",
        )

        # ---- 11. 重启: 两份号和内容都能查 --------------------------------
        report.section("11. 杀掉服务进程并用同一数据库重启")
        server.restart()
        report.check("重启后健康检查通过", True)

        st1, doc1r = api.call("GET", f"/api/documents/{doc1_no}")
        st2, doc2r = api.call("GET", f"/api/documents/{doc2_no}")
        report.check(
            f"重启后旧单 {doc1_no} 可查且内容仍为 20",
            st1 == 200 and doc1r["document"]["doc_no"] == doc1_no and doc1r["document"]["value"] == 20
            and doc1r["document"]["snapshot"]["used_segment"]["coefficient"] == "2",
            f"status={st1}",
        )
        report.check(
            f"重启后新单 {doc2_no} 可查且内容为 30、变更标注完整",
            st2 == 200 and doc2r["document"]["value"] == 30
            and doc2r["document"]["change"]["previous_doc_no"] == doc1_no
            and doc2r["document"]["change"]["previous_value"] == "20",
            f"status={st2}",
        )
        st, cb1r = api.call("GET", f"/api/correction-batches/{cb_main}")
        st, cbbr = api.call("GET", f"/api/correction-batches/{cb_b}")
        report.check("重启后主更正批次仍为 applied", cb1r["batch"]["status"] == "applied", "")
        report.check(
            "重启后冲突批次 B 仍为 conflicted 且冲突范围可查",
            cbbr["batch"]["status"] == "conflicted"
            and cbbr["batch"]["conflict"]["conflict_ranges"][0]["valid_from"] == D(5),
            "",
        )
        st, r1r = api.call("GET", f"/api/readings/{r1_id}")
        st, r0r = api.call("GET", f"/api/readings/{r0_id}")
        st, ruler_demo = api.call("GET", "/api/rulers/demo-ruler")
        st, ruler_race = api.call("GET", "/api/rulers/race-ruler")
        report.check("重启后读数当前解释不变: R1=30, R0=20",
                     r1r["reading"]["interpretation"]["value"] == 30
                     and r0r["reading"]["interpretation"]["value"] == 20, "")
        report.check("重启后尺子版本不变: demo=3, race=2",
                     ruler_demo["ruler"]["version"] == 3 and ruler_race["ruler"]["version"] == 2,
                     f"demo={ruler_demo['ruler']['version']} race={ruler_race['ruler']['version']}")

        # ---- 12. 结论对照 ------------------------------------------------
        report.section("12. 需求 5 示例对照(第5日原读数 10)")
        print(f"  基础刻度        : 第1-10日 系数 2 (第1日录入)")
        print(f"  更正刻度        : 第4-6日 系数 3 (第8日录入, 追溯适用)")
        print(f"  第7日知悉视图   : 10 × 2 = {v7b['value']}  (期望 20)")
        print(f"  第8日/目前认可  : 10 × 3 = {v8['value']}  (期望 30)")
        print(f"  第7日签发旧单   : {doc1_no} = {doc1['value']}  (期望 20, 快照系数2)")
        print(f"  更正后重签新单  : {doc2_no} = {doc2['value']}  (期望 30, 标注旧值20)")
        print(f"  重启后两份单据   : 均可按单号查询, 内容不变")

        print(f"\n通过 {report.passes} 项断言, 失败 {len(report.failures)} 项。")
        if report.failures:
            print("\n失败项:")
            for f in report.failures:
                print(f"  - {f}")
            print(f"\n服务日志: {log_path}")
            return 1
        print("🎉 演示全部通过。接口可独立运行: python -m ruler_api --port 8765")
        return 0
    finally:
        server.stop()


if __name__ == "__main__":
    sys.exit(main())
