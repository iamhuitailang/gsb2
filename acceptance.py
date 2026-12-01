#!/usr/bin/env python3
"""本机端到端验收脚本 —— 样品袋编号服务。

验收场景(对应需求 1~5):
  A. 启动服务(临时 SQLite 库 + 随机本地端口, 开启故障注入钩子)。
  B. 同一批次上两组请求并行申请(各 5 个连续号), 核对区间互不交叉、合起来连续;
     另有同标记并发重试、同标记顺序重试、非法请求整组失败等检查。
  C. 废号: 废弃一个编号, 核对历史保留、永不重新分配; 有效号补打返回原用途/原内容、
     次数累加; 同一补打标记重试不重复计数; 对废号补打得到明确 409 NUMBER_VOIDED。
  D. 故障注入(一次主注入): 带 X-SNS-Fault 头申请 3 个号 —— 服务提交后立即退出,
     客户端看到连接中断; 直接查 SQLite 确认「发号已保存」。
  E. 重启服务: 带同一申请标记重试 => 拿回原来那组(13~15 之类的实际区间), 不多耗号;
     重启后新申请拿到预期的下一号。
  F. 补打中断恢复(需求 4 的补打条款): 对有效号做一次带故障的补打(提交计数后进程退出),
     再次重启, 同补打标记重试 => 只计一次。
  G. 全量对账: 全部编号序号恰好 1..N 无重复无缺口; 废号集合、补打次数、申请组数一致。

运行:  python3 acceptance.py
退出码: 0 = 全部检查通过; 1 = 有失败。
"""

from __future__ import annotations

import http.client
import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from numbersvc.client import ApiError, Client, ConnectionFailed  # noqa: E402

HOST = "127.0.0.1"
BATCH = "ACC01"
FAULT_HEADER = "X-SNS-Fault"
FAULT_MODE = "commit-then-exit"

# 任何 locale 下都保证中文输出/日志可编码。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001
        pass


# --------------------------------------------------------------------- 报告


class Report:
    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []
        self.section_name = ""

    def section(self, title: str) -> None:
        self.section_name = title
        print(f"\n{'=' * 72}\n{title}\n{'=' * 72}", flush=True)

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        self.items.append(
            {"section": self.section_name, "name": name, "ok": bool(ok), "detail": detail}
        )
        tag = "PASS" if ok else "FAIL"
        line = f"[{tag}] {name}"
        if detail:
            line += f"  |  {detail}"
        print(line, flush=True)
        return bool(ok)

    @property
    def passed(self) -> int:
        return sum(1 for i in self.items if i["ok"])

    @property
    def failed(self) -> int:
        return sum(1 for i in self.items if not i["ok"])

    def write_json(self, path: Path) -> None:
        path.write_text(
            json.dumps(
                {
                    "total": len(self.items),
                    "passed": self.passed,
                    "failed": self.failed,
                    "items": self.items,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )


# ----------------------------------------------------------------- 服务进程


def free_port() -> int:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind((HOST, 0))
    port = s.getsockname()[1]
    s.close()
    return port


class ServerProcess:
    """管理一个 run_server.py 子进程; 支持正常停止与故障退出后重启。"""

    def __init__(self, root: Path, db_path: Path, port: int, log_path: Path) -> None:
        self.root = root
        self.db_path = db_path
        self.port = port
        self.log_path = log_path
        self.proc: subprocess.Popen | None = None
        self._logf = None

    def start(self, timeout: float = 25.0) -> Client:
        if self._logf is not None:
            self._logf.close()
        self._logf = self.log_path.open("ab")
        self._logf.write(f"\n----- server start {time.strftime('%Y-%m-%d %H:%M:%S')} -----\n".encode())
        self._logf.flush()
        env = os.environ.copy()
        env.update(
            {
                "SNS_HOST": HOST,
                "SNS_PORT": str(self.port),
                "SNS_DB": str(self.db_path),
                "SNS_FAULT_HOOK": "1",
                "PYTHONIOENCODING": "utf-8",
                "PYTHONUTF8": "1",
                "PYTHONPATH": str(self.root) + os.pathsep + env.get("PYTHONPATH", ""),
            }
        )
        self.proc = subprocess.Popen(
            [sys.executable, str(self.root / "run_server.py"),
             "--host", HOST, "--port", str(self.port), "--db", str(self.db_path)],
            cwd=str(self.root),
            env=env,
            stdout=self._logf,
            stderr=subprocess.STDOUT,
        )
        client = Client(f"http://{HOST}:{self.port}", timeout=5)
        deadline = time.time() + timeout
        last_err = ""
        while time.time() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError(
                    f"服务进程提前退出 code={self.proc.returncode}\n{self.read_log_tail()}"
                )
            try:
                client.health()
                return client
            except (ConnectionFailed, OSError, ApiError) as exc:
                last_err = str(exc)
                time.sleep(0.25)
        raise RuntimeError(f"等待服务健康检查超时: {last_err}\n{self.read_log_tail()}")

    def wait_exit(self, timeout: float = 15.0) -> int | None:
        assert self.proc is not None
        return self.proc.wait(timeout=timeout)

    def stop(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=10)
        if self._logf is not None:
            self._logf.close()
            self._logf = None

    def read_log_tail(self, max_bytes: int = 4000) -> str:
        try:
            data = self.log_path.read_bytes()[-max_bytes:]
            return data.decode("utf-8", "replace")
        except OSError:
            return "(无日志)"


def raw_post_with_fault(port: int, path: str, payload: dict[str, Any]) -> tuple[int | None, str]:
    """用裸 http.client 发带故障头的请求, 返回 (HTTP状态或None, 结果描述)。

    服务端在提交后、响应前 os._exit, 预期客户端拿不到响应(连接被关闭/重置)。
    """
    conn = http.client.HTTPConnection(HOST, port, timeout=10)
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    try:
        conn.request(
            "POST",
            path,
            body=body,
            headers={
                "Content-Type": "application/json; charset=utf-8",
                "Content-Length": str(len(body)),
                FAULT_HEADER: FAULT_MODE,
            },
        )
        resp = conn.getresponse()
        data = resp.read()
        return resp.status, data.decode("utf-8", "replace")
    except (http.client.HTTPException, OSError) as exc:
        return None, f"{type(exc).__name__}: {exc}"
    finally:
        conn.close()


def db_query(db_path: Path, sql: str, params: tuple = ()) -> list[dict[str, Any]]:
    conn = sqlite3.connect(str(db_path), timeout=5)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(sql, params).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


# --------------------------------------------------------------------- 主流程


def main() -> int:
    report = Report()
    work = Path(tempfile.mkdtemp(prefix="sns-accept-"))
    db_path = work / "numbers.db"
    log_path = work / "server.log"
    report_path = work / "acceptance-report.json"
    port = free_port()

    print(f"验收工作目录: {work}")
    print(f"数据库文件:   {db_path}")
    print(f"服务日志:     {log_path}")
    print(f"监听地址:     http://{HOST}:{port}")
    print(f"Python:       {sys.executable} ({sys.version.split()[0]})")

    server = ServerProcess(ROOT, db_path, port, log_path)
    client: Client | None = None
    fatal: str | None = None

    try:
        # ------------------------------------------------------------ A 启动
        report.section("A. 启动本地服务(临时库)")
        try:
            client = server.start()
            h = client.health()
            report.check(
                "健康检查返回 ok 且版本正确",
                h.get("ok") is True and h.get("version") == "1.0.0",
                f"version={h.get('version')} db={h.get('db')}",
            )
        except Exception as exc:  # noqa: BLE001
            report.check("服务启动并通过健康检查", False, repr(exc))
            report.write_json(report_path)
            print(f"\n[FATAL] 服务无法启动, 终止验收:\n{traceback.format_exc()}")
            server.stop()
            return 1

        # ------------------------------------------------------------ B 批次+并行
        report.section("B. 按批次两组并行申请(需求1/2)")
        batch = client.create_batch(BATCH, "验收批次-样品袋")
        report.check("创建验收批次 ACC01", batch.get("code") == BATCH, f"existed={batch.get('existed')}")

        # 非法请求整组失败、不留任何数据
        try:
            client.allocate("NOT-EXIST-BATCH", 2, "x", key="neg-batch")
            report.check("不存在批次的申请被拒绝", False, "未返回错误")
        except ApiError as exc:
            report.check(
                "不存在批次的申请返回 404 BATCH_NOT_FOUND 且无残留",
                exc.status == 404 and exc.code == "BATCH_NOT_FOUND",
                f"status={exc.status} code={exc.code}",
            )
        try:
            client.allocate(BATCH, 0, "x", key="neg-qty")
            report.check("qty=0 被拒绝", False, "未返回错误")
        except ApiError as exc:
            report.check("qty=0 返回 400 INVALID_REQUEST", exc.status == 400,
                         f"status={exc.status} code={exc.code}")
        neg_alloc = client.list_allocations()
        report.check("失败申请不产生任何申请记录(整组原子)", all(
            a["key"] not in ("neg-batch", "neg-qty") for a in neg_alloc),
            f"allocations={[a['key'] for a in neg_alloc]}")

        # 两组并行: 同一批次、不同申请标记、各 5 个
        wave: dict[str, dict[str, Any] | BaseException] = {}

        def run_group(tag: str, key: str, qty: int, purpose: str) -> None:
            try:
                wave[tag] = client.allocate(BATCH, qty, purpose,
                                            content=f"PRINT-CONTENT-{tag}", key=key)
            except BaseException as exc:  # noqa: BLE001
                wave[tag] = exc

        t1 = threading.Thread(target=run_group, args=("P1", "acc-parallel-P1", 5, "土壤样品-重金属筛查"))
        t2 = threading.Thread(target=run_group, args=("P2", "acc-parallel-P2", 5, "水质样品-常规指标"))
        t0 = time.time()
        t1.start(); t2.start(); t1.join(30); t2.join(30)
        elapsed = time.time() - t0

        p1 = wave.get("P1")
        p2 = wave.get("P2")
        report.check("两组并行请求均成功返回",
                     isinstance(p1, dict) and isinstance(p2, dict),
                     f"耗时 {elapsed:.2f}s; P1={type(p1).__name__}; P2={type(p2).__name__}")

        p1_codes = [n["code"] for n in p1["numbers"]] if isinstance(p1, dict) else []
        p2_codes = [n["code"] for n in p2["numbers"]] if isinstance(p2, dict) else []
        p1_seqs = [n["seq"] for n in p1["numbers"]] if isinstance(p1, dict) else []
        p2_seqs = [n["seq"] for n in p2["numbers"]] if isinstance(p2, dict) else []

        report.check("每组都是连续区间且数量正确",
                     p1_seqs == list(range(p1_seqs[0], p1_seqs[-1] + 1)) if p1_seqs else False,
                     f"P1 区间 seq={p1_seqs and (p1_seqs[0], p1_seqs[-1])} 数量={len(p1_seqs)}")
        report.check("每组都是连续区间且数量正确",
                     p2_seqs == list(range(p2_seqs[0], p2_seqs[-1] + 1)) if p2_seqs else False,
                     f"P2 区间 seq={p2_seqs and (p2_seqs[0], p2_seqs[-1])} 数量={len(p2_seqs)}")

        union_seqs = sorted(p1_seqs + p2_seqs)
        report.check("两组编号无交叉, 合起来恰好覆盖 1..10",
                     union_seqs == list(range(1, 11)) and len(set(p1_codes) & set(p2_codes)) == 0,
                     f"P1={p1_codes}\n             P2={p2_codes}")

        wave_numbers = (p1["numbers"] if isinstance(p1, dict) else []) + (
            p2["numbers"] if isinstance(p2, dict) else []
        )
        format_ok = all(
            n["code"] == make_code_checked(BATCH, n["seq"])
            and n["purpose"]
            and n["first_allocated_at"]
            and n["reprint_count"] == 0
            for n in wave_numbers
        )
        report.check("编号格式为 批次-四位序号, 且带用途/初次申请时间/补打次数",
                     format_ok and len(wave_numbers) == 10,
                     "示例: " + (p1_codes[0] if p1_codes else "-"))

        batches = {b["code"]: b for b in client.list_batches()}
        expected_next = batches[BATCH]["next_seq"]
        report.check("批次计数器下一号 = 11(两组共消耗 10 个)",
                     expected_next == 11, f"next_seq={expected_next}")

        # ------------------------------------------------- C 幂等标记重试
        report.section("C. 申请标记幂等重试(需求2)")
        replay_p1 = client.allocate(BATCH, 5, "土壤样品-重金属筛查",
                                    content="PRINT-CONTENT-P1", key="acc-parallel-P1")
        report.check("同一申请标记顺序重试返回原来那组(replayed=true)",
                     replay_p1.get("replayed") is True
                     and [n["code"] for n in replay_p1["numbers"]] == p1_codes,
                     f"返回 {[n['code'] for n in replay_p1['numbers']]}")
        batches = {b["code"]: b for b in client.list_batches()}
        report.check("重试不消耗新号码, 下一号仍为 11", batches[BATCH]["next_seq"] == 11,
                     f"next_seq={batches[BATCH]['next_seq']}")

        # 同一标记被两个线程并发重试 => 只产生一组
        race: dict[str, Any] = {}

        def race_worker(tag: str) -> None:
            try:
                race[tag] = client.allocate(BATCH, 2, "同标记并发重试",
                                            content="RACE-CONTENT", key="acc-race-key")
            except BaseException as exc:  # noqa: BLE001
                race[tag] = exc

        rt1 = threading.Thread(target=race_worker, args=("r1",))
        rt2 = threading.Thread(target=race_worker, args=("r2",))
        rt1.start(); rt2.start(); rt1.join(30); rt2.join(30)
        rr1, rr2 = race.get("r1"), race.get("r2")
        race_codes = (
            [n["code"] for n in rr1["numbers"]]
            if isinstance(rr1, dict) and isinstance(rr2, dict)
            and [n["code"] for n in rr2["numbers"]] == [n["code"] for n in rr1["numbers"]]
            else []
        )
        report.check("同一申请标记并发请求得到完全相同的一组",
                     isinstance(rr1, dict) and isinstance(rr2, dict)
                     and rr1.get("replayed") in (True, False) and bool(race_codes),
                     f"codes={race_codes}")
        if race_codes:
            report.check("并发同标记只新增 2 个号(11~12)",
                          [n["seq"] for n in rr1["numbers"]] == [11, 12],
                          f"seqs={[n['seq'] for n in rr1['numbers']]}")
            expected_next = 13

        got_alloc = client.get_allocation("acc-parallel-P1")
        report.check("可按申请标记查出原组记录",
                     got_alloc["key"] == "acc-parallel-P1" and len(got_alloc["numbers"]) == 5,
                     f"start={got_alloc['start_seq']} end={got_alloc['end_seq']}")

        # ----------------------------------------------- D 废号 + 补打语义
        report.section("D. 废号保留历史 / 补打原内容 / 无效补打明确结果(需求1/3)")
        void_code = p1_codes[0]
        rp_code = p2_codes[0]
        original_rp = client.get_number(rp_code)

        void_res = client.void_number(void_code, reason="标签打印模糊且袋体破损, 判废")
        report.check(f"废弃编号 {void_code} 成功",
                     void_res.get("changed") is True
                     and void_res["number"]["status"] == "voided",
                     f"reason={void_res['number'].get('void_reason')}")
        void_detail = client.get_number(void_code)
        report.check("废号仍可查, 保留用途/初次申请时间与 allocated+voided 历史",
                     void_detail["status"] == "voided"
                     and void_detail["purpose"] == "土壤样品-重金属筛查"
                     and bool(void_detail["first_allocated_at"])
                     and [e["type"] for e in void_detail["history"]] == ["allocated", "voided"],
                     f"history={[e['type'] for e in void_detail['history']]}")
        void_again = client.void_number(void_code, reason="再次废弃")
        report.check("对已废号再次废弃是幂等操作(changed=false), 不重复写历史",
                     void_again.get("changed") is False
                     and [e["type"] for e in client.get_number(void_code)["history"]]
                     == ["allocated", "voided"],
                     "")

        # 有效号补打: 带标记第一次
        rp1 = client.reprint(rp_code, key="acc-rp-1")
        report.check(f"有效号 {rp_code} 补打成功, 次数=1 且返回原始用途与内容",
                     rp1["ok"] is True
                     and rp1["reprint"]["reprint_count"] == 1
                     and rp1["reprint"]["purpose"] == original_rp["purpose"]
                     and rp1["reprint"]["content"] == original_rp["content"]
                     == "PRINT-CONTENT-P2",
                     f"purpose={rp1['reprint']['purpose']!r} content={rp1['reprint']['content']!r}")
        # 同补打标记重试
        rp1_replay = client.reprint(rp_code, key="acc-rp-1")
        report.check("同一补打标记重试返回首次补打结果(replayed), 次数不增加",
                     rp1_replay.get("replayed") is True
                     and rp1_replay["reprint"]["reprint_count"] == 1,
                     f"count={rp1_replay['reprint']['reprint_count']}")
        # 不带标记再补一次 => 2
        rp2 = client.reprint(rp_code)
        rp_detail = client.get_number(rp_code)
        report.check("再次补打后补打次数=2, 历史有 2 条 reprinted 事件",
                     rp2["reprint"]["reprint_count"] == 2
                     and rp_detail["reprint_count"] == 2
                     and sum(1 for e in rp_detail["history"] if e["type"] == "reprinted") == 2,
                     f"reprint_count={rp_detail['reprint_count']}")

        # 废号补打 => 明确错误
        try:
            client.reprint(void_code, key="acc-rp-void-1")
            report.check(f"废号 {void_code} 的补打被明确拒绝", False, "服务端返回了成功")
            void_rp_err = None
        except ApiError as exc:
            void_rp_err = exc
            report.check(f"废号 {void_code} 补打返回 409 NUMBER_VOIDED 明确结果",
                         exc.status == 409 and exc.code == "NUMBER_VOIDED"
                         and "废" in (exc.message or ""),
                         f"status={exc.status} error={exc.code} msg={exc.message}")
        void_after = client.get_number(void_code)
        report.check("失败补打不计入补打次数, 但留下 reprint_rejected 审计",
                     void_after["reprint_count"] == 0
                     and "reprint_rejected" in [e["type"] for e in void_after["history"]],
                     f"reprint_count={void_after['reprint_count']} "
                     f"history={[e['type'] for e in void_after['history']]}")
        try:
            client.reprint(void_code, key="acc-rp-void-1")
            report.check("废号补打标记重试仍返回同一明确拒绝(幂等)", False, "未抛错")
        except ApiError as exc:
            report.check("废号补打同一标记重试仍是 409 NUMBER_VOIDED",
                         exc.status == 409 and exc.code == "NUMBER_VOIDED",
                         f"status={exc.status} code={exc.code}")

        # ------------------------------------------------- E 故障注入: 发号
        report.section("E. 故障注入: 发号已保存但回应未返回(需求4/5)")
        fault_key = "acc-fault-1"
        fault_qty = 3
        fault_payload = {
            "idempotency_key": fault_key,
            "batch_code": BATCH,
            "qty": fault_qty,
            "purpose": "故障注入-断线前已保存的申请",
            "content": "FAULT-LABEL-CONTENT-13-15",
        }
        fault_start_seq = expected_next  # 应为 13
        report.check(f"故障前批次下一号={fault_start_seq}(故障组预期区间 {fault_start_seq}.."
                     f"{fault_start_seq + fault_qty - 1})",
                     fault_start_seq == 13, f"expected_next={fault_start_seq}")

        status, desc = raw_post_with_fault(port, "/api/allocations", fault_payload)
        report.check("携带故障头的申请在响应前中断(客户端拿不到 HTTP 响应)",
                     status is None, f"status={status}; {desc}")

        try:
            rc = server.wait_exit(timeout=15)
            report.check("服务进程在提交后崩溃退出(模拟断线+中断)", rc is not None,
                         f"returncode={rc}")
        except subprocess.TimeoutExpired:
            report.check("服务进程在提交后崩溃退出", False, "进程 15s 内未退出")
            server.stop()
            raise

        log_tail = server.read_log_tail()
        report.check("服务日志记录了故障注入点", "fault injection" in log_tail or "故障注入" in log_tail,
                     "见 server.log")

        # 直接查库: 已提交的发号操作真实落盘
        db_alloc = db_query(
            db_path, "SELECT key, start_seq, end_seq, qty, response_json FROM allocations WHERE key=?",
            (fault_key,),
        )
        db_numbers = db_query(
            db_path,
            "SELECT code, seq, status, purpose, content FROM numbers WHERE allocation_key=? ORDER BY seq",
            (fault_key,),
        )
        report.check("重启前直接查 SQLite: 故障申请的整组记录已保存",
                     len(db_alloc) == 1
                     and db_alloc[0]["start_seq"] == fault_start_seq
                     and db_alloc[0]["end_seq"] == fault_start_seq + fault_qty - 1,
                     f"alloc={db_alloc and {k: db_alloc[0][k] for k in ('start_seq','end_seq','qty')}}")
        fault_codes_db = [r["code"] for r in db_numbers]
        report.check("重启前直接查 SQLite: 3 个编号已落盘且内容正确",
                     fault_codes_db == [make_code_checked(BATCH, s)
                                        for s in range(fault_start_seq, fault_start_seq + fault_qty)]
                     and all(r["content"] == fault_payload["content"] for r in db_numbers),
                     f"codes={fault_codes_db}")

        # ------------------------------------------------- F 重启 + 重试
        report.section("F. 重启后恢复: 同一标记重试拿回原组, 不多耗号(需求4)")
        client = server.start()  # 同库同端口重启
        h = client.health()
        report.check("服务用同一数据库重启并通过健康检查", h.get("ok") is True,
                     f"db={h.get('db')}")

        replay_fault = client.allocate(
            BATCH, fault_qty, fault_payload["purpose"],
            content=fault_payload["content"], key=fault_key,
        )
        replay_codes = [n["code"] for n in replay_fault["numbers"]]
        report.check("重启后带同一申请标记重试 => 返回故障前那一组(replayed=true)",
                     replay_fault.get("replayed") is True and replay_codes == fault_codes_db,
                     f"codes={replay_codes}")
        report.check("重启后申请记录仍只有一条故障标记(无重复申请)",
                     len([a for a in client.list_allocations() if a["key"] == fault_key]) == 1,
                     "")
        batches = {b["code"]: b for b in client.list_batches()}
        report.check("重启后计数器未回退也未多耗: 下一号 = 16(10 并行 + 2 并发同标记 + 3 故障)",
                     batches[BATCH]["next_seq"] == 16,
                     f"next_seq={batches[BATCH]['next_seq']}")
        expected_next = 16

        # 重启后的第一个新申请 => 下一号 16
        after = client.allocate(BATCH, 1, "重启后新申请-验证下一号",
                                 content="AFTER-RESTART-CONTENT", key="acc-after-restart")
        after_code = after["numbers"][0]["code"]
        report.check("重启后首个新编号 = ACC01-0016(接续故障组, 无空洞无重复)",
                     after["start_seq"] == 16 and after_code == "ACC01-0016",
                     f"start={after['start_seq']} code={after_code}")
        batches = {b["code"]: b for b in client.list_batches()}
        report.check("新申请后服务记录的下一号 = ACC01-0017",
                     batches[BATCH]["next_seq"] == 17,
                     f"next_seq={batches[BATCH]['next_seq']}")
        expected_next = 17

        # ------------------------- G. 补打中断恢复(需求4 的「补打」条款)
        report.section("G. 补打中断: 提交后崩溃, 重启同标记重试不重复计数")
        rp_fault_code = p2_codes[1]  # 一个尚未补打过的有效号
        rp_fault_key = "acc-rp-fault-1"
        status, desc = raw_post_with_fault(
            port, f"/api/numbers/{rp_fault_code}/reprint", {"idempotency_key": rp_fault_key}
        )
        report.check("带故障头的补打请求在响应前中断", status is None, f"status={status}; {desc}")
        try:
            rc = server.wait_exit(timeout=15)
            report.check("补打故障同样导致进程退出", rc is not None, f"returncode={rc}")
        except subprocess.TimeoutExpired:
            report.check("补打故障导致进程退出", False, "超时未退出")
            server.stop()
            raise

        rp_db = db_query(
            db_path, "SELECT key, code, outcome, http_status, response_json FROM reprint_requests WHERE key=?",
            (rp_fault_key,),
        )
        rp_num_db = db_query(db_path, "SELECT code, reprint_count FROM numbers WHERE code=?",
                             (rp_fault_code,))
        report.check("重启前查库: 补打操作已保存(成功, 计数=1)",
                     len(rp_db) == 1 and rp_db[0]["outcome"] == "succeeded"
                     and rp_num_db and rp_num_db[0]["reprint_count"] == 1,
                     f"reprint_requests={len(rp_db)} count={rp_num_db[0]['reprint_count'] if rp_num_db else '-'}")

        client = server.start()  # 第二次重启
        rp_replay = client.reprint(rp_fault_code, key=rp_fault_key)
        rp_final = client.get_number(rp_fault_code)
        rp_events = [e for e in rp_final["history"] if e["type"] == "reprinted"]
        report.check("重启后同补打标记重试返回原补打结果(replayed), 计数仍为 1(未双计)",
                     rp_replay.get("replayed") is True
                     and rp_replay["reprint"]["reprint_count"] == 1
                     and rp_final["reprint_count"] == 1 and len(rp_events) == 1,
                     f"reprint_count={rp_final['reprint_count']} reprinted_events={len(rp_events)}")

        # ------------------------------------------------- H 全量对账
        report.section("H. 全量对账(分配范围/废号/补打次数/重启下一号)")
        all_numbers = client.list_numbers(batch_code=BATCH, limit=1000)["numbers"]
        seqs_all = sorted(n["seq"] for n in all_numbers)
        codes_all = [n["code"] for n in all_numbers]
        report.check("编号总数 = 16(5+5+2+3+1), 序号恰好 1..16 无重复无缺口",
                     len(all_numbers) == 16 and seqs_all == list(range(1, 17))
                     and len(set(codes_all)) == 16,
                     f"total={len(all_numbers)} seq范围={seqs_all[0]}..{seqs_all[-1]}")

        voided = sorted(n["code"] for n in all_numbers if n["status"] == "voided")
        active_count = sum(1 for n in all_numbers if n["status"] == "active")
        report.check("废号集合恰好为被废弃的那一个, 其余 15 个均为 active",
                     voided == [void_code] and active_count == 15,
                     f"voided={voided} active={active_count}")

        void_final = client.get_number(void_code)
        report.check("废号仍携带原始用途与打印内容(补打可找到原来的用途和内容)",
                     void_final["purpose"] == "土壤样品-重金属筛查"
                     and void_final["content"] == "PRINT-CONTENT-P1",
                     f"purpose={void_final['purpose']!r} content={void_final['content']!r}")

        counts = {n["code"]: n["reprint_count"] for n in all_numbers}
        reprint_counts_ok = (
            counts.get(rp_code) == 2
            and counts.get(rp_fault_code) == 1
            and counts.get(void_code) == 0
            and all(
                v == 0
                for c, v in counts.items()
                if c not in (rp_code, rp_fault_code, void_code)
            )
        )
        report.check(
            f"补打次数核对: {rp_code}=2, {rp_fault_code}=1(故障补打), 废号 {void_code}=0, 其余=0",
            reprint_counts_ok,
            f"rp_code({rp_code})={counts.get(rp_code)}; "
            f"fault_rp({rp_fault_code})={counts.get(rp_fault_code)}; "
            f"void({void_code})={counts.get(void_code)}",
        )

        allocations = client.list_allocations(BATCH)
        keys = sorted(a["key"] for a in allocations)
        expected_keys = sorted(["acc-parallel-P1", "acc-parallel-P2", "acc-race-key",
                                "acc-fault-1", "acc-after-restart"])
        report.check("申请记录恰为 5 个申请标记, 各组数量合计 16",
                     keys == expected_keys and sum(a["qty"] for a in allocations) == 16,
                     f"keys={keys}")

        # SQLite 完整性 + 跨表一致性
        integrity = db_query(db_path, "PRAGMA integrity_check")
        orphan = db_query(
            db_path,
            """SELECT n.code FROM numbers n LEFT JOIN allocations a ON n.allocation_key = a.key
               WHERE a.key IS NULL""",
        )
        report.check("SQLite integrity_check=ok 且所有编号都能关联到申请记录",
                     integrity and integrity[0].get("integrity_check") == "ok" and not orphan,
                     f"integrity={integrity[0] if integrity else '-'} orphan={len(orphan)}")

        print("\n" + "-" * 72)
        print("编号分配总览(按序号):")
        for n in sorted(all_numbers, key=lambda x: x["seq"]):
            flag = "废" if n["status"] == "voided" else "  "
            print(f"  {flag} {n['code']:<14} 补打={n['reprint_count']}  "
                  f"用途={n['purpose']}")
        print("-" * 72)

    except Exception as exc:  # noqa: BLE001 - 验收脚本顶层兜底
        fatal = traceback.format_exc()
        report.check("验收过程未发生未预期异常", False, repr(exc))
        print(f"\n[FATAL] 验收脚本异常:\n{fatal}")
    finally:
        if client is not None and server.proc is not None and server.proc.poll() is None:
            try:
                client.health()  # 最后一次健康记录
            except Exception:  # noqa: BLE001
                pass
        server.stop()
        report.write_json(report_path)

    # ---------------------------------------------------------------- 汇总
    print(f"\n{'#' * 72}")
    print(f"验收结果: {report.passed} 通过 / {report.failed} 失败, 共 {len(report.items)} 项检查")
    print(f"详细 JSON 报告: {report_path}")
    print(f"现场目录(含数据库与服务日志, 可人工复查): {work}")
    print(f"{'#' * 72}")

    if report.failed or fatal:
        print("\n失败项:")
        for item in report.items:
            if not item["ok"]:
                print(f"  - [{item['section']}] {item['name']} :: {item['detail']}")
        return 1
    print("\n全部验收检查通过 ✅  需求 1~5 均已在本机核对。")
    return 0


def make_code_checked(batch: str, seq: int) -> str:
    # 与 numbersvc.store.make_code 保持同一格式(验收脚本独立实现一份做交叉核对)。
    return f"{batch}-{seq:04d}"


if __name__ == "__main__":
    raise SystemExit(main())
