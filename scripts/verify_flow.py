#!/usr/bin/env python3
"""模板发布服务的本地可重复端到端流程核对（仅用标准库）。

它会：
  1. 在 `.verify/last-run/` 下用全新 SQLite 数据库拉起真实服务子进程；
  2. 阶段 1  核对内置模板与三家门店的初始指向；
  3. 阶段 2  并发保存：同一草稿版本的多个编辑只有一个成功，
             失败方拿到 409 + 当前草稿并可重试；另有 6 路爆发与非法请求；
  4. 阶段 3  并发发布同一确认草稿：生成互不重复、内容一致的不可变版本，
             并验证「确认后草稿继续改，已发布版本内容冻结」；
  5. 阶段 4  确定性复现需求 4 的叙事：Bob 上线 v2 → Carol 随后发布 vLatest
             并上线 → Alice 基于 v2 的陈旧回退必须被 409 拒绝且不覆盖
             vLatest；审计轨迹可查原版本/去向；Alice 重读后重试成功；
  6. 阶段 5  多轮「并发发布 + 回退」CAS 竞态（每轮独立门店）+ 8 路同店
             切换爆发，断言恰好一个切换生效、其余冲突且审计完整；
  7. 阶段 6  杀掉服务并用同一数据库重启，比对重启前后完整状态快照
             （草稿、版本正文与指纹、门店指针、切换审计），并验证重启后
             仍可继续写入；
  8. 阶段 7  直接以只读方式打开 SQLite 做完整性/外键/指针链/快照一致性
             检查，证明失败请求没有留下半套状态。

退出码：全部通过为 0，否则为 1。每次运行都会重建 `.verify/last-run/`，
其中保留 `esl-template.db`、`server.log` 和 `report.json` 供人工查看。

用法：
    python3 scripts/verify_flow.py [--rounds N]
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

REPO = Path(__file__).resolve().parent.parent
RUN_DIR = REPO / ".verify" / "last-run"
TEMPLATE_ID = "esl-fresh-demo"


# ---------------------------------------------------------------------------
# 输出与断言
# ---------------------------------------------------------------------------

class Report:
    def __init__(self) -> None:
        self.checks: list[dict] = []
        self.passed = 0
        self.failed = 0

    def section(self, title: str) -> None:
        print(f"\n{'=' * 78}\n{title}\n{'=' * 78}", flush=True)

    def check(self, name: str, ok: bool, detail: Any = "") -> bool:
        ok = bool(ok)
        self.checks.append({
            "name": name, "ok": ok,
            "detail": str(detail)[:3000],
        })
        if ok:
            self.passed += 1
            print(f"  [PASS] {name}", flush=True)
        else:
            self.failed += 1
            print(f"  [FAIL] {name}", flush=True)
            if detail:
                for line in str(detail).splitlines()[:12]:
                    print(f"         | {line}", flush=True)
        return ok


def canon(obj: Any) -> str:
    """规范 JSON：用于比较两份模板内容是否语义一致。"""
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def mark(content: dict, marker: str) -> dict:
    """基于一份模板复制出带唯一标记的新内容（仍是合法模板）。"""
    new_content = copy.deepcopy(content)
    new_content["name"] = f"{content.get('name', '模板')} · MARKER-{marker}"
    return new_content


# ---------------------------------------------------------------------------
# HTTP 客户端
# ---------------------------------------------------------------------------

def http_request(method: str, url: str, body: dict | None = None,
                 timeout: float = 20.0) -> tuple[int, dict]:
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw.decode("utf-8")) if raw else {})
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            payload = {"raw": raw.decode("utf-8", "replace")}
        return exc.code, payload


class Client:
    def __init__(self, base: str):
        self.base = base

    def call(self, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
        return http_request(method, self.base + path, body)

    def health(self) -> tuple[int, dict]:
        return self.call("GET", "/api/health")

    def draft(self) -> tuple[int, dict]:
        return self.call("GET", "/api/draft")

    def put_draft(self, base_version: Any, content: dict,
                  actor: str | None = None) -> tuple[int, dict]:
        body: dict[str, Any] = {"base_version": base_version, "content": content}
        if actor is not None:
            body["actor"] = actor
        return self.call("PUT", "/api/draft", body)

    def versions(self) -> tuple[int, dict]:
        return self.call("GET", "/api/versions")

    def version(self, version_id: str) -> tuple[int, dict]:
        return self.call("GET", f"/api/versions/{version_id}")

    def publish(self, draft_version: int, actor: str | None = None,
                note: str | None = None) -> tuple[int, dict]:
        body: dict[str, Any] = {"draft_version": draft_version}
        if actor is not None:
            body["actor"] = actor
        if note is not None:
            body["note"] = note
        return self.call("POST", "/api/publish", body)

    def stores(self) -> tuple[int, dict]:
        return self.call("GET", "/api/stores")

    def store(self, store_id: str) -> tuple[int, dict]:
        return self.call("GET", f"/api/stores/{store_id}")

    def create_store(self, store_id: str, name: str,
                     initial_version: str | None = None) -> tuple[int, dict]:
        body: dict[str, Any] = {"store_id": store_id, "name": name}
        if initial_version is not None:
            body["initial_version"] = initial_version
        return self.call("POST", "/api/stores", body)

    def switch(self, store_id: str, to_version: str,
               expected_version: str | None = None, actor: str | None = None,
               reason: str | None = None) -> tuple[int, dict]:
        body: dict[str, Any] = {"to_version": to_version}
        if expected_version is not None:
            body["expected_version"] = expected_version
        if actor is not None:
            body["actor"] = actor
        if reason is not None:
            body["reason"] = reason
        return self.call("POST", f"/api/stores/{store_id}/switch", body)

    def switches(self, store_id: str, limit: int = 200) -> tuple[int, dict]:
        return self.call("GET", f"/api/stores/{store_id}/switches?limit={limit}")


def run_jobs(jobs: list[Callable[[], Any]]) -> list[Any]:
    """所有任务在同一 Barrier 后同时发起，最大化真实并发；异常被捕获返回。"""
    barrier = threading.Barrier(len(jobs))

    def runner(fn: Callable[[], Any]) -> Any:
        barrier.wait()
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001 - 核对脚本要收集而不是中断
            return {"_exception": f"{type(exc).__name__}: {exc}"}

    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        futures = [pool.submit(runner, fn) for fn in jobs]
        return [future.result() for future in futures]


def statuses_of(results: list[Any]) -> list[Any]:
    """从 run_jobs 的 (status, body) 结果里安全提取状态码；异常项记 None。"""
    return [item[0] if isinstance(item, tuple) and item else None for item in results]


# ---------------------------------------------------------------------------
# 服务子进程生命周期
# ---------------------------------------------------------------------------

class ServerProcess:
    def __init__(self, run_dir: Path):
        self.run_dir = run_dir
        self.db = run_dir / "esl-template.db"
        self.port_file = run_dir / "port.txt"
        self.log_path = run_dir / "server.log"
        self.proc: subprocess.Popen | None = None
        self.log_fh = None
        self.port: int | None = None
        self.base = ""

    @staticmethod
    def _free_port() -> int:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        return port

    def start(self) -> None:
        self.port = self._free_port()
        if self.port_file.exists():
            self.port_file.unlink()
        self.log_fh = self.log_path.open("wb")
        env = os.environ.copy()
        env["PYTHONPATH"] = str(REPO) + (
            os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else ""
        )
        self.proc = subprocess.Popen(
            [
                sys.executable, "-m", "esl_publish.server",
                "--db", str(self.db),
                "--host", "127.0.0.1",
                "--port", str(self.port),
                "--port-file", str(self.port_file),
            ],
            cwd=str(REPO),
            env=env,
            stdout=self.log_fh,
            stderr=subprocess.STDOUT,
        )
        self.base = f"http://127.0.0.1:{self.port}"
        self._wait_ready()

    def _wait_ready(self, timeout: float = 25.0) -> None:
        deadline = time.time() + timeout
        last_error: Exception | None = None
        while time.time() < deadline:
            if self.proc is not None and self.proc.poll() is not None:
                raise RuntimeError(
                    f"服务进程提前退出，code={self.proc.returncode}\n{self.tail_log()}"
                )
            try:
                status, body = http_request("GET", self.base + "/api/health", timeout=2)
                if status == 200 and body.get("ok") is True:
                    return
            except Exception as exc:  # noqa: BLE001
                last_error = exc
            time.sleep(0.25)
        raise RuntimeError(f"服务在 {timeout}s 内未就绪: {last_error}\n{self.tail_log()}")

    def stop(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()  # SIGTERM -> 服务的优雅停机处理
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)
        if self.log_fh is not None:
            self.log_fh.close()
            self.log_fh = None

    def restart(self) -> None:
        self.stop()
        self.start()  # 同一个 --db 文件，验证持久化指向

    def tail_log(self, lines: int = 40) -> str:
        try:
            text = self.log_path.read_text(encoding="utf-8", errors="replace")
            return "\n".join(text.splitlines()[-lines:])
        except OSError:
            return "(暂无服务日志)"


# ---------------------------------------------------------------------------
# 状态快照（重启比对用）
# ---------------------------------------------------------------------------

def snapshot(api: Client) -> dict:
    _, draft = api.draft()
    _, versions_summary = api.versions()
    full_versions = []
    for item in versions_summary.get("versions", []):
        _, body = api.version(item["id"])
        full_versions.append(body["version"])
    _, stores = api.stores()
    events: dict[str, list] = {}
    for store in stores.get("stores", []):
        _, history = api.switches(store["store_id"], limit=500)
        events[store["store_id"]] = history.get("events", [])
    return {
        "draft": draft,
        "versions": full_versions,
        "stores": stores,
        "events": events,
    }


# ---------------------------------------------------------------------------
# 各核对阶段
# ---------------------------------------------------------------------------

def phase_seed(api: Client, report: Report, ctx: dict) -> None:
    report.section("阶段 1/7 · 内置模板、初始发布版本与三家门店")

    status, health = api.health()
    report.check("健康检查 /api/health 正常",
                 status == 200 and health.get("ok") is True, f"status={status} body={health}")

    status, draft = api.draft()
    template = draft.get("content", {})
    report.check("初始草稿为 v1 且带内置简短模板",
                 status == 200 and draft.get("version") == 1
                 and bool(template.get("name"))
                 and isinstance(template.get("elements"), list)
                 and len(template["elements"]) >= 3,
                 f"status={status} version={draft.get('version')} name={template.get('name')}")
    ctx["template"] = template

    status, versions = api.versions()
    ids = [v["id"] for v in versions.get("versions", [])]
    report.check("初始只有一个已发布版本 v1", status == 200 and ids == ["v1"], f"ids={ids}")

    status, v1 = api.version("v1")
    report.check("发布版本 v1 的内容与内置模板逐语义一致（不可变快照起点）",
                 status == 200 and canon(v1["version"]["content"]) == canon(template),
                 f"status={status}")

    status, latest = api.call("GET", "/api/versions/latest")
    report.check("GET /api/versions/latest 读取全局当前发布版（初始为 v1）",
                 status == 200 and latest.get("version", {}).get("id") == "v1"
                 and canon(latest["version"]["content"]) == canon(template),
                 f"status={status} id={latest.get('version', {}).get('id')}")

    status, stores_resp = api.stores()
    stores = {s["store_id"]: s for s in stores_resp.get("stores", [])}
    report.check("内置三家演示门店 store-001/002/003",
                 set(stores) == {"store-001", "store-002", "store-003"},
                 f"stores={sorted(stores)}")
    report.check("三家门店当前都指向 v1",
                 all(s.get("current_version_id") == "v1" for s in stores.values()),
                 f"pointers={ {k: v.get('current_version_id') for k, v in stores.items()} }")


def phase_draft_concurrency(api: Client, report: Report, ctx: dict) -> None:
    report.section("阶段 2/7 · 并发保存草稿（乐观锁 base_version）")

    # 2a. 三轮「两人从同一版本修改」+ 失败方读取当前版本重试
    for round_index in range(3):
        _, current = api.draft()
        base_version = current["version"]
        base_content = current["content"]
        marker_a = f"DRAFT-R{round_index}-A"
        marker_b = f"DRAFT-R{round_index}-B"
        payloads = [mark(base_content, marker_a), mark(base_content, marker_b)]

        results = run_jobs([
            lambda p=payloads[0], v=base_version, m=marker_a: api.put_draft(v, p, actor=f"editor-{m}"),
            lambda p=payloads[1], v=base_version, m=marker_b: api.put_draft(v, p, actor=f"editor-{m}"),
        ])
        statuses = statuses_of(results)
        winners = [item for item in results if isinstance(item, tuple) and item[0] == 200]
        losers = [item for item in results if isinstance(item, tuple) and item[0] == 409]

        report.check(
            f"第 {round_index + 1} 轮：两个同基版本编辑恰好 1 成功(200)、1 冲突(409)",
            sorted(statuses) == [200, 409],
            f"statuses={statuses} errors={[item[1].get('error') for item in results if isinstance(item, tuple)]}"
            f" exceptions={[item.get('_exception') for item in results if isinstance(item, dict) and item.get('_exception')]}",
        )
        if len(winners) != 1 or len(losers) != 1:
            continue

        win_body = winners[0][1]
        lose_body = losers[0][1]
        win_draft = win_body["draft"]
        winner_index = next(
            (i for i, p in enumerate(payloads)
             if canon(win_draft["content"]) == canon(p)), -1,
        )
        winner_marker = [marker_a, marker_b][winner_index]

        report.check(
            f"第 {round_index + 1} 轮：胜者把草稿推进到 v{base_version + 1}",
            win_draft.get("version") == base_version + 1,
            f"winner version={win_draft.get('version')}",
        )
        report.check(
            f"第 {round_index + 1} 轮：冲突响应携带当前草稿 v{base_version + 1}（含胜者内容）供重试",
            lose_body.get("error") == "draft_conflict"
            and lose_body.get("current", {}).get("version") == base_version + 1
            and canon(lose_body["current"]["content"]) == canon(win_draft["content"]),
            f"conflict={json.dumps(lose_body, ensure_ascii=False)[:600]}",
        )

        _, after = api.draft()
        report.check(
            f"第 {round_index + 1} 轮：服务端草稿就是胜者内容，败者内容未落库",
            after["version"] == base_version + 1
            and canon(after["content"]) == canon(win_draft["content"])
            and winner_marker in after["content"].get("name", ""),
            f"current name={after['content'].get('name')}",
        )

        retry_content = mark(lose_body["current"]["content"], f"RETRY-R{round_index}")
        retry_status, retry_body = api.put_draft(
            lose_body["current"]["version"], retry_content, actor=f"loser-retry-{round_index}"
        )
        report.check(
            f"第 {round_index + 1} 轮：败者基于冲突响应中的当前版本重试成功（v{base_version + 2}）",
            retry_status == 200
            and retry_body.get("draft", {}).get("version") == base_version + 2
            and f"RETRY-R{round_index}" in retry_body.get("draft", {}).get("content", {}).get("name", ""),
            f"status={retry_status} body={json.dumps(retry_body, ensure_ascii=False)[:400]}",
        )

    # 2b. 六路同时基于同一版本爆发
    _, current = api.draft()
    base_version = current["version"]
    base_content = current["content"]
    burst_count = 6
    payloads = [mark(base_content, f"BURST-DRAFT-{i}") for i in range(burst_count)]
    results = run_jobs([
        lambda i=i, p=payloads[i]: api.put_draft(base_version, p, actor=f"burst-editor-{i}")
        for i in range(burst_count)
    ])
    statuses = statuses_of(results)
    report.check(
        f"{burst_count} 路并发保存同一基版本：恰好 1 个 200、{burst_count - 1} 个 409",
            sorted(statuses) == [200] + [409] * (burst_count - 1),
            f"statuses={statuses}",
    )
    _, after_burst = api.draft()
    report.check(
        "并发爆发后草稿只前进 1 版，且内容属于唯一胜者（无交错写入）",
        after_burst["version"] == base_version + 1
        and any(canon(after_burst["content"]) == canon(p) for p in payloads),
        f"before=v{base_version} after=v{after_burst['version']} name={after_burst['content'].get('name')}",
    )

    # 2c. 非法 / 陈旧请求不得改动状态
    bad_status, bad_body = api.put_draft(999999, after_burst["content"], actor="bad-base")
    report.check("携带不存在的 base_version 保存 → 409 draft_conflict",
                 bad_status == 409 and bad_body.get("error") == "draft_conflict",
                 f"status={bad_status} code={bad_body.get('error')}")

    bad_status, bad_body = api.put_draft(after_burst["version"], {"name": "残缺模板"}, actor="bad")
    report.check("结构不完整的模板 → 400 invalid_template",
                 bad_status == 400 and bad_body.get("error") == "invalid_template",
                 f"status={bad_status} code={bad_body.get('error')}")

    _, unchanged = api.draft()
    report.check("被拒绝的编辑没有留下任何草稿版本",
                 unchanged["version"] == after_burst["version"],
                 f"v{unchanged['version']} != v{after_burst['version']}")

    missing_status, _ = api.put_draft(None, after_burst["content"])
    report.check("缺少 base_version → 400", missing_status == 400, f"status={missing_status}")


def phase_publish(api: Client, report: Report, ctx: dict) -> None:
    report.section("阶段 3/7 · 发布不可变版本：确认内容冻结，草稿后续改动不影响已发版本")

    _, current = api.draft()
    confirmed_content = mark(current["content"], "CONFIRMED-定稿内容")
    status, confirmed_draft = api.put_draft(
        current["version"], confirmed_content, actor="reviewer"
    )
    report.check("先把待确认内容存为一个草稿版本", status == 200,
                 f"status={status} body={json.dumps(confirmed_draft, ensure_ascii=False)[:300]}")
    confirmed_dv = confirmed_draft["draft"]["version"]

    status, published = api.publish(confirmed_dv, actor="reviewer", note="验收确认发布")
    confirm_vid = published.get("version", {}).get("id")
    report.check("按确认时指定的草稿版本发布 → 201 且得到 v2（v1 为内置初始版）",
                 status == 201 and published.get("ok") is True and confirm_vid == "v2",
                 f"status={status} body={json.dumps(published, ensure_ascii=False)[:500]}")
    ctx["confirm_vid"] = confirm_vid
    ctx["confirmed_content"] = confirmed_content

    # 确认之后草稿继续改动
    after_content = mark(confirmed_content, "AFTER-CONFIRM-草稿继续改动")
    status, after_draft = api.put_draft(confirmed_dv, after_content, actor="editor-after")
    report.check("确认发布后草稿仍可基于该版本继续编辑",
                 status == 200 and after_draft["draft"]["version"] == confirmed_dv + 1,
                 f"status={status}")
    after_dv = after_draft["draft"]["version"]
    ctx["after_dv"] = after_dv
    ctx["after_content"] = after_content

    status, frozen = api.version(confirm_vid)
    report.check(
        "已发布版本内容 == 确认时的草稿内容，且与确认之后的草稿不同（快照不可变）",
        status == 200
        and canon(frozen["version"]["content"]) == canon(confirmed_content)
        and canon(frozen["version"]["content"]) != canon(after_content),
        f"published={frozen.get('version', {}).get('content', {}).get('name')} "
        f"draft={after_content.get('name')}",
    )

    status, missing = api.publish(999999, actor="ghost")
    report.check("发布不存在的草稿版本 → 404 且不产生新版本",
                 status == 404 and missing.get("error") == "draft_version_not_found",
                 f"status={status} code={missing.get('error')}")

    # 四路并发发布同一个草稿版本
    burst_count = 4
    results = run_jobs([
        lambda i=i: api.publish(after_dv, actor=f"concurrent-pub-{i}", note=f"并发发布#{i}")
        for i in range(burst_count)
    ])
    statuses = statuses_of(results)
    bodies = [item[1] for item in results if isinstance(item, tuple)]
    ids = [b.get("version", {}).get("id") for b in bodies]
    report.check(f"{burst_count} 路并发发布同一确认草稿全部成功（发布是追加式，不互相阻塞）",
                 all(s == 201 for s in statuses), f"statuses={statuses}")
    report.check("并发发布得到互不重复的版本 id", len(set(ids)) == burst_count, f"ids={ids}")
    report.check("所有并发快照内容一致且逐语义等于指定草稿",
                 all(canon(b.get("version", {}).get("content", {})) == canon(after_content)
                     for b in bodies),
                 f"ids={ids}")

    _, versions = api.versions()
    all_ids = [v["id"] for v in versions.get("versions", [])]
    report.check("发布版本 id 连续递增 v1..vN，无空洞",
                 all_ids == [f"v{i}" for i in range(1, len(all_ids) + 1)],
                 f"ids={all_ids}")


def phase_rollback_narrative(api: Client, report: Report, ctx: dict) -> None:
    report.section("阶段 4/7 · 需求 4 确定性复现：陈旧回退不能覆盖他人随后的新版本")

    store_id = "store-001"
    old_vid = "v1"
    new_vid = ctx["confirm_vid"]  # v2，确认定稿版

    status, store0 = api.store(store_id)
    report.check(f"{store_id} 开始时指向旧版 {old_vid}",
                 status == 200 and store0["store"]["current_version_id"] == old_vid,
                 f"status={status} pointer={store0.get('store', {}).get('current_version_id')}")

    # Bob：基于 v1 把门店上线到 v2
    status, bob_switch = api.switch(
        store_id, new_vid, expected_version=old_vid, actor="bob", reason="定稿模板上线"
    )
    report.check("Bob 执行 v1 → v2 上线成功，审计记录原版本与去向",
                 status == 200
                 and bob_switch["event"]["status"] == "committed"
                 and bob_switch["event"]["from_version_id"] == old_vid
                 and bob_switch["event"]["to_version_id"] == new_vid
                 and bob_switch["store"]["current_version_id"] == new_vid,
                 f"status={status} body={json.dumps(bob_switch, ensure_ascii=False)[:500]}")

    # Alice 读取门店，看到当前是 v2，准备把它回退到 v1（她的请求携带 expected=v2）
    alice_expected = new_vid

    # Carol：在 Alice 发出回退之前，发布一个更新版本并把门店切过去
    status, carol_pub = api.publish(
        ctx["after_dv"], actor="carol", note="Carol 随后发布的新版本"
    )
    latest_vid = carol_pub.get("version", {}).get("id")
    ctx["carol_vid"] = latest_vid
    report.check("Carol 发布了一个更新的不可变版本", status == 201 and bool(latest_vid),
                 f"status={status} body={json.dumps(carol_pub, ensure_ascii=False)[:300]}")

    status, carol_switch = api.switch(
        store_id, latest_vid, expected_version=new_vid, actor="carol", reason="新版本上线"
    )
    report.check("Carol 把门店从 v2 推进到她的新版本",
                 status == 200 and carol_switch["store"]["current_version_id"] == latest_vid,
                 f"status={status} pointer={carol_switch.get('store', {}).get('current_version_id')}")

    # 此刻 Alice 的陈旧回退才到达服务端
    status, alice_stale = api.switch(
        store_id, old_vid, expected_version=alice_expected,
        actor="alice", reason="按我打开时的 v2 回退到 v1"
    )
    report.check("Alice 基于 v2 的回退被 409 拒绝——不能覆盖 Carol 的新版本",
                 status == 409
                 and alice_stale.get("error") == "switch_conflict"
                 and alice_stale.get("current", {}).get("current_version_id") == latest_vid,
                 f"status={status} body={json.dumps(alice_stale, ensure_ascii=False)[:700]}")
    report.check("拒绝响应自带冲突审计：原版本 v2、去向 v1、冲突时实际当前=Carol 新版",
                 alice_stale.get("event", {}).get("status") == "conflict"
                 and alice_stale["event"].get("from_version_id") == new_vid
                 and alice_stale["event"].get("to_version_id") == old_vid
                 and alice_stale["event"].get("detail", {}).get("actual_current_version") == latest_vid,
                 f"event={json.dumps(alice_stale.get('event'), ensure_ascii=False)}")

    status, store_now = api.store(store_id)
    report.check("拒绝之后门店指针仍是 Carol 的新版本（失败请求未改动任何状态）",
                 store_now["store"]["current_version_id"] == latest_vid,
                 f"pointer={store_now['store']['current_version_id']}")

    status, history = api.switches(store_id)
    events = history.get("events", [])
    bob_ev = next((e for e in events if e.get("actor") == "bob" and e.get("status") == "committed"), None)
    carol_ev = next((e for e in events if e.get("actor") == "carol" and e.get("status") == "committed"), None)
    alice_conflict = next((e for e in events if e.get("actor") == "alice" and e.get("status") == "conflict"), None)
    report.check(
        "回退轨迹可查：Bob(v1→v2)、Carol(v2→新版)、Alice(冲突 v2→v1) 三条记录的原版本/去向齐全",
        bool(bob_ev and carol_ev and alice_conflict)
        and bob_ev["from_version_id"] == old_vid and bob_ev["to_version_id"] == new_vid
        and carol_ev["from_version_id"] == new_vid and carol_ev["to_version_id"] == latest_vid
        and alice_conflict["from_version_id"] == new_vid and alice_conflict["to_version_id"] == old_vid,
        f"events={[(e['actor'], e['status'], e['from_version_id'], e['to_version_id']) for e in events]}",
    )

    # Alice 重新读取当前版本后重试
    status, alice_retry = api.switch(
        store_id, old_vid, expected_version=latest_vid,
        actor="alice", reason="读到当前新版本后，重新发起回退"
    )
    report.check("Alice 基于最新指针重试回退成功（新版 → v1）",
                 status == 200
                 and alice_retry["event"]["status"] == "committed"
                 and alice_retry["event"]["from_version_id"] == latest_vid
                 and alice_retry["event"]["to_version_id"] == old_vid
                 and alice_retry["store"]["current_version_id"] == old_vid,
                 f"status={status} body={json.dumps(alice_retry, ensure_ascii=False)[:500]}")

    status, final_store = api.store(store_id)
    report.check("门店最终指向旧版 v1，且其内容仍是内置模板（旧版本不可变）",
                 final_store["store"]["current_version_id"] == old_vid
                 and canon(final_store["store"]["current_version"]["content"]) == canon(ctx["template"]),
                 f"pointer={final_store['store']['current_version_id']}")

    status, bad_rollback = api.switch(store_id, "v999999", expected_version=old_vid, actor="x")
    report.check("回退到不存在的版本 → 404", status == 404 and bad_rollback.get("error") == "version_not_found",
                 f"status={status} code={bad_rollback.get('error')}")
    status, after_bad = api.store(store_id)
    report.check("404 之后门店指针保持 v1 不变",
                 after_bad["store"]["current_version_id"] == old_vid,
                 f"pointer={after_bad['store']['current_version_id']}")


def phase_contention(api: Client, report: Report, args: argparse.Namespace, ctx: dict) -> None:
    report.section(f"阶段 5/7 · 并发发布与回退竞态（{args.rounds} 轮独立门店 + 8 路同店爆发）")

    old_vid = "v1"
    base_vid = ctx["confirm_vid"]  # 每轮的共同基版本 v2
    race_stores: list[str] = []

    for round_index in range(args.rounds):
        store_id = f"race-{round_index:02d}"
        status, created = api.create_store(store_id, f"竞态门店{round_index + 1:02d}",
                                           initial_version=base_vid)
        report.check(f"[轮 {round_index + 1}] 创建 {store_id} 并初始指向 {base_vid}",
                     status == 201 and created.get("store", {}).get("current_version_id") == base_vid,
                     f"status={status} body={json.dumps(created, ensure_ascii=False)[:300]}")
        if status != 201:
            continue
        race_stores.append(store_id)

        draft_version = ctx["after_dv"]

        def publisher_job(i: int = round_index, sid: str = store_id, dv: int = draft_version) -> dict:
            pub_status, pub = api.publish(dv, actor=f"race-pub-{i}")
            new_vid = pub.get("version", {}).get("id")
            sw_status, sw = api.switch(
                sid, new_vid, expected_version=base_vid,
                actor=f"race-pub-{i}", reason="并发发布后上线",
            )
            return {"kind": "P", "pub_status": pub_status, "new_vid": new_vid,
                    "sw_status": sw_status, "sw": sw}

        def roller_job(sid: str = store_id, i: int = round_index) -> dict:
            sw_status, sw = api.switch(
                sid, old_vid, expected_version=base_vid,
                actor=f"race-roll-{i}", reason="并发回退到旧版",
            )
            return {"kind": "R", "sw_status": sw_status, "sw": sw}

        results = run_jobs([publisher_job, roller_job])
        pub_result = next((x for x in results if x.get("kind") == "P"), {"_exception": "missing"})
        roll_result = next((x for x in results if x.get("kind") == "R"), {"_exception": "missing"})

        report.check(f"[轮 {round_index + 1}] 并发中的发布请求本身成功创建新版本",
                     pub_result.get("pub_status") == 201 and bool(pub_result.get("new_vid")),
                     f"result={pub_result}")

        switch_statuses = [pub_result.get("sw_status"), roll_result.get("sw_status")]
        committed = [x for x in (pub_result, roll_result) if x.get("sw_status") == 200]
        conflicted = [x for x in (pub_result, roll_result) if x.get("sw_status") == 409]
        report.check(
            f"[轮 {round_index + 1}] 两个携带同一 expected={base_vid} 的切换恰好一个生效、一个冲突",
            sorted(switch_statuses) == [200, 409],
            f"switch_statuses={switch_statuses} "
            f"P_error={pub_result.get('sw', {}).get('error')} R_error={roll_result.get('sw', {}).get('error')} "
            f"exc={[x.get('_exception') for x in results if '_exception' in x]}",
        )
        if len(committed) != 1 or len(conflicted) != 1:
            continue

        winner_target = committed[0]["sw"]["event"]["to_version_id"]
        candidate_targets = {pub_result.get("new_vid"), old_vid}
        report.check(f"[轮 {round_index + 1}] 唯一生效切换的去向是两个候选之一",
                     winner_target in candidate_targets,
                     f"winner={winner_target} candidates={candidate_targets}")

        status, store = api.store(store_id)
        report.check(f"[轮 {round_index + 1}] 门店最终指针等于唯一生效者的去向",
                     store["store"]["current_version_id"] == winner_target,
                     f"pointer={store.get('store', {}).get('current_version_id')} winner={winner_target}")

        status, history = api.switches(store_id, limit=50)
        events = history.get("events", [])
        committed_events = [e for e in events if e["status"] == "committed"]
        conflict_events = [e for e in events if e["status"] == "conflict"]
        report.check(
            f"[轮 {round_index + 1}] 审计恰好 1 条 committed + 1 条 conflict，原版本均为 {base_vid}",
            len(committed_events) == 1 and len(conflict_events) == 1
            and committed_events[0]["from_version_id"] == base_vid
            and conflict_events[0]["from_version_id"] == base_vid,
            f"events={[(e['status'], e['from_version_id'], e['to_version_id']) for e in events]}",
        )
        loser_event = conflicted[0]["sw"].get("event", {})
        report.check(
            f"[轮 {round_index + 1}] 冲突记录的「实际当前」= 最终指针，证明败者写入被整体拒绝",
            loser_event.get("detail", {}).get("actual_current_version") == winner_target
            and conflict_events[0].get("detail", {}).get("actual_current_version") == winner_target,
            f"loser_event={json.dumps(loser_event, ensure_ascii=False)}",
        )

    ctx["race_stores"] = race_stores

    # 5b. 同一门店 8 路切换同时基于同一基版本，目标各不相同
    burst_sid = "burst-store"
    status, created = api.create_store(burst_sid, "八路爆发门店", initial_version=base_vid)
    report.check(f"创建爆发门店 {burst_sid}", status == 201,
                 f"status={status} body={json.dumps(created, ensure_ascii=False)[:300]}")
    target_ids: list[str] = []
    for i in range(8):
        status, pub = api.publish(ctx["after_dv"], actor=f"burst-pub-{i}")
        target_ids.append(pub["version"]["id"])

    jobs = [
        lambda i=i, target=target_ids[i]: api.switch(
            burst_sid, target, expected_version=base_vid, actor=f"burst-switch-{i}"
        )
        for i in range(8)
    ]
    results = run_jobs(jobs)
    statuses = statuses_of(results)
    report.check("8 路同基版本切换爆发：恰好 1 个 200、7 个 409",
                 sorted(statuses) == [200] + [409] * 7,
                 f"statuses={statuses} exc={[b for b in results if isinstance(b, dict) and b.get('_exception')]}")

    winner_body = next((item[1] for item in results if isinstance(item, tuple) and item[0] == 200), None)
    winner_target = winner_body["event"]["to_version_id"] if winner_body else None
    status, store = api.store(burst_sid)
    report.check("爆发后门店指针等于唯一胜者的目标版本",
                 store["store"]["current_version_id"] == winner_target and winner_target in target_ids,
                 f"pointer={store.get('store', {}).get('current_version_id')} winner={winner_target}")

    status, history = api.switches(burst_sid, limit=100)
    events = history.get("events", [])
    report.check("爆发审计完整：1 条 committed + 7 条 conflict，无丢失",
                 sum(e["status"] == "committed" for e in events) == 1
                 and sum(e["status"] == "conflict" for e in events) == 7,
                 f"counts={ {s: sum(e['status']==s for e in events) for s in ('committed','conflict')} }")
    ctx["burst_store"] = burst_sid


def phase_restart(api: Client, server: ServerProcess, report: Report, ctx: dict) -> None:
    report.section("阶段 6/7 · 服务重启后的版本指向与审计轨迹")

    before = snapshot(api)
    ctx["snapshot_before"] = before

    server.restart()
    api.base = server.base
    # restart() 内部已等待健康检查；这里再确认一次
    status, health = api.health()
    report.check("重启后服务健康检查正常", status == 200 and health.get("ok") is True,
                 f"status={status} body={health}")

    after = snapshot(api)
    if before == after:
        report.check("重启前后完整状态快照完全一致（草稿/版本正文/门店指针/全部审计）", True)
    else:
        diffs = []
        if before["draft"] != after["draft"]:
            diffs.append(f"draft: before={canon(before['draft'])[:400]} after={canon(after['draft'])[:400]}")
        if canon(before["versions"]) != canon(after["versions"]):
            diffs.append("versions 内容不一致")
        if before["stores"] != after["stores"]:
            diffs.append("stores 不一致")
        if before["events"] != after["events"]:
            diffs.append("switch events 不一致")
        report.check("重启前后完整状态快照完全一致（草稿/版本正文/门店指针/全部审计）",
                     False, "\n".join(diffs)[:2000])

    before_pointers = {s["store_id"]: s["current_version_id"] for s in before["stores"]["stores"]}
    after_pointers = {s["store_id"]: s["current_version_id"] for s in after["stores"]["stores"]}
    report.check("重启后所有门店的版本指向保持不变", before_pointers == after_pointers,
                 f"before={before_pointers}\nafter={after_pointers}")
    report.check("重启后草稿版本号与内容不变",
                 before["draft"]["version"] == after["draft"]["version"]
                 and canon(before["draft"]["content"]) == canon(after["draft"]["content"]),
                 f"before v{before['draft']['version']} after v{after['draft']['version']}")
    before_fp = [(v["id"], v["content_sha256"]) for v in before["versions"]]
    after_fp = [(v["id"], v["content_sha256"]) for v in after["versions"]]
    report.check("重启后所有发布版本的 id 与内容指纹不变", before_fp == after_fp,
                 f"before={before_fp}\nafter={after_fp}")

    # 重启后写入链路仍可用，且版本号在持久化基础上继续
    _, draft = api.draft()
    status, edited = api.put_draft(
        draft["version"], mark(draft["content"], "AFTER-RESTART-可继续写入"), actor="post-restart"
    )
    report.check("重启后可基于持久化草稿继续编辑（版本号接续）",
                 status == 200 and edited.get("draft", {}).get("version") == draft["version"] + 1,
                 f"status={status} before=v{draft['version']}")

    status, published = api.publish(edited["draft"]["version"], actor="post-restart")
    report.check("重启后发布链路可用", status == 201 and bool(published.get("version", {}).get("id")),
                 f"status={status} body={json.dumps(published, ensure_ascii=False)[:300]}")

    status, switched = api.switch("store-003", ctx["confirm_vid"], expected_version="v1",
                                  actor="post-restart", reason="重启后切换验证")
    report.check("重启后门店切换（store-003: v1 → %s）可用并留痕" % ctx["confirm_vid"],
                 status == 200
                 and switched.get("store", {}).get("current_version_id") == ctx["confirm_vid"]
                 and switched.get("event", {}).get("status") == "committed",
                 f"status={status} body={json.dumps(switched, ensure_ascii=False)[:400]}")


def phase_db_integrity(db_path: Path, report: Report) -> None:
    report.section("阶段 7/7 · SQLite 落盘核对：失败请求没有留下半套状态")

    if not db_path.exists():
        report.check("数据库文件存在", False, str(db_path))
        return
    header = db_path.read_bytes()[:16]
    report.check("数据库是合法 SQLite 文件（SQLite format 3）",
                 header.startswith(b"SQLite format 3"), f"header={header!r}")

    uri = f"file:{db_path}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    try:
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
        report.check("PRAGMA integrity_check 返回 ok", integrity == "ok", str(integrity)[:500])

        fk_violations = conn.execute("PRAGMA foreign_key_check").fetchall()
        report.check("外键约束无违例", fk_violations == [], f"violations={fk_violations[:5]}")

        current_ver = conn.execute(
            "SELECT version FROM draft_current WHERE template_id = ?", (TEMPLATE_ID,)
        ).fetchone()[0]
        max_rev = conn.execute(
            "SELECT MAX(version) FROM draft_revisions WHERE template_id = ?", (TEMPLATE_ID,)
        ).fetchone()[0]
        rev_count = conn.execute(
            "SELECT COUNT(*) FROM draft_revisions WHERE template_id = ?", (TEMPLATE_ID,)
        ).fetchone()[0]
        report.check("草稿指针 == 最大修订号 == 修订行数（版本链连续、无半截追加）",
                     current_ver == max_rev == rev_count,
                     f"current={current_ver} max={max_rev} count={rev_count}")

        bad_pointers = conn.execute(
            "SELECT s.store_id, s.current_version_id FROM stores s"
            " LEFT JOIN published_versions p ON p.id = s.current_version_id"
            " WHERE p.id IS NULL"
        ).fetchall()
        report.check("所有门店指针都指向真实存在的发布版本", bad_pointers == [], f"bad={bad_pointers}")

        seqs = [row[0] for row in conn.execute("SELECT seq FROM published_versions ORDER BY seq")]
        report.check("发布版本 seq 从 1 连续递增", seqs == list(range(1, len(seqs) + 1)), f"seqs={seqs}")

        chain_mismatch = []
        for store_id, pointer in conn.execute("SELECT store_id, current_version_id FROM stores"):
            last_committed = conn.execute(
                "SELECT to_version_id FROM switch_events"
                " WHERE store_id = ? AND status = 'committed' ORDER BY id DESC LIMIT 1",
                (store_id,),
            ).fetchone()
            if last_committed is not None and last_committed[0] != pointer:
                chain_mismatch.append((store_id, pointer, last_committed[0]))
        report.check("每家门店最终指针 == 其最后一条 committed 切换的去向（指针与审计链一致）",
                     chain_mismatch == [], f"mismatch={chain_mismatch}")

        status_counts = dict(conn.execute(
            "SELECT status, COUNT(*) FROM switch_events GROUP BY status"
        ).fetchall())
        report.check("切换审计中 committed 与 conflict 记录都存在（失败尝试同样留痕）",
                     status_counts.get("committed", 0) > 0 and status_counts.get("conflict", 0) > 0,
                     f"counts={status_counts}")

        empty_content = conn.execute(
            "SELECT COUNT(*) FROM draft_revisions WHERE content IS NULL OR length(content) = 0"
        ).fetchone()[0]
        report.check("每条草稿修订都有完整内容（无空壳版本）", empty_content == 0, f"empty={empty_content}")

        snapshot_diffs = conn.execute(
            """
            SELECT p.id, p.draft_version FROM published_versions p
            JOIN draft_revisions d
              ON d.template_id = p.template_id AND d.version = p.draft_version
            WHERE p.content <> d.content
            """
        ).fetchall()
        report.check("每条发布快照与所确认的草稿版本内容逐字节一致",
                     snapshot_diffs == [], f"diffs={snapshot_diffs[:5]}")

        orphan_events = conn.execute(
            "SELECT e.id FROM switch_events e LEFT JOIN stores s ON s.store_id = e.store_id"
            " WHERE s.store_id IS NULL"
        ).fetchall()
        report.check("切换审计没有孤立事件（都属于存在的门店）", orphan_events == [],
                     f"orphans={orphan_events[:5]}")
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="模板发布服务本地可重复流程核对")
    parser.add_argument("--rounds", type=int, default=6,
                        help="阶段 5 的独立门店竞态轮数（默认 6）")
    args = parser.parse_args(argv)

    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass

    print("=" * 78)
    print("门店电子价签模板发布服务 · 本地可重复流程核对")
    print(f"仓库目录 : {REPO}")
    print(f"Python   : {sys.executable} ({sys.version.split()[0]})")
    print(f"竞态轮数 : {args.rounds}")
    print("=" * 78)

    if RUN_DIR.exists():
        shutil.rmtree(RUN_DIR)
    RUN_DIR.mkdir(parents=True)
    print(f"运行目录 : {RUN_DIR}（每次运行重建，含数据库 / server.log / report.json）")

    report = Report()
    server = ServerProcess(RUN_DIR)
    ctx: dict = {}
    try:
        server.start()
        api = Client(server.base)
        phase_seed(api, report, ctx)
        phase_draft_concurrency(api, report, ctx)
        phase_publish(api, report, ctx)
        phase_rollback_narrative(api, report, ctx)
        phase_contention(api, report, args, ctx)
        phase_restart(api, server, report, ctx)
    except Exception as exc:  # noqa: BLE001
        import traceback
        traceback.print_exc()
        report.check("核对流程本身未发生意外异常", False,
                     f"{type(exc).__name__}: {exc}\n{server.tail_log()}")
    finally:
        server.stop()

    phase_db_integrity(server.db, report)

    report_path = RUN_DIR / "report.json"
    report_path.write_text(
        json.dumps(
            {"passed": report.passed, "failed": report.failed, "checks": report.checks},
            ensure_ascii=False, indent=2,
        ),
        encoding="utf-8",
    )

    print(f"\n{'=' * 78}")
    print(f"核对结果：通过 {report.passed} 项，失败 {report.failed} 项")
    print(f"结构化报告: {report_path}")
    print(f"数据库文件: {server.db}")
    print(f"服务日志  : {server.log_path}")
    if report.failed:
        print("\n---- 服务日志末尾（便于定位） ----")
        print(server.tail_log(60))
        print("=" * 78)
        print("结果：FAIL —— 请查看上面的 [FAIL] 项与日志。")
        return 1
    print("=" * 78)
    print("结果：ALL PASS —— 并发保存 / 并发发布与回退 / 重启指向 / 无半套状态 均符合预期。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
