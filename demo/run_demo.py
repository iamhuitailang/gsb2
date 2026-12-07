"""端到端可复验小样：真实拉起本机 HTTP 服务，覆盖需求里的全部流程。

运行：
    python3 demo/run_demo.py

脚本会：
1. 在临时目录建数据文件，子进程方式启动 courseware_service；
2. 两个提案改不同段落，用线程屏障同时提交审批，验证可并行完成；
3. 两条提案改同一段，先落一个，另一个必须 409 显示"原稿已动过"，reconfirm 后再落；
4. 双语提案缺项被拒（不留半套）；完整双语提案两语一起变更；
5. 发布幂等：同一 idempotency_key 重发不另起一版；旧发布读冻结快照；
6. 杀掉服务进程再重启，数据、审批记录、diff、explain 全部还在。
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# ----------------------------------------------------------------------
# 极简 HTTP 客户端
# ----------------------------------------------------------------------
class Client:
    def __init__(self, base: str):
        self.base = base

    def call(self, method: str, path: str, body: dict | None = None, expect: int | None = None):
        data = None
        headers = {"Content-Type": "application/json; charset=utf-8"}
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        # 并行打满时内核可能在 listen 队列边缘重置连接，客户端做有限重试
        last_exc = None
        for attempt in range(5):
            req = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
            try:
                with urllib.request.urlopen(req, timeout=10) as resp:
                    status, payload = resp.status, json.loads(resp.read().decode("utf-8"))
                break
            except urllib.error.HTTPError as exc:
                status, payload = exc.code, json.loads(exc.read().decode("utf-8"))
                break
            except (urllib.error.URLError, ConnectionError) as exc:
                last_exc = exc
                time.sleep(0.1 * (attempt + 1))
        else:
            raise AssertionError(f"{method} {path} 重试后仍连接失败: {last_exc}")
        if expect is not None and status != expect:
            raise AssertionError(f"{method} {path} 期望 {expect}，实际 {status}: {payload}")
        return status, payload

    def get(self, path, expect=200):
        return self.call("GET", path, None, expect)

    def post(self, path, body, expect=200):
        return self.call("POST", path, body, expect)


# ----------------------------------------------------------------------
# 输出小工具
# ----------------------------------------------------------------------
PASS = 0

def step(title: str) -> None:
    print(f"\n=== {title} ===")

def check(cond: bool, msg: str) -> None:
    global PASS
    if not cond:
        raise AssertionError("检查失败: " + msg)
    PASS += 1
    print(f"  ✓ {msg}")


def wait_healthy(client: Client, proc: subprocess.Popen) -> None:
    for _ in range(50):
        if proc.poll() is not None:
            raise RuntimeError(f"服务进程提前退出，code={proc.returncode}")
        try:
            status, _ = client.get("/healthz")
            if status == 200:
                return
        except OSError:
            pass
        time.sleep(0.1)
    raise RuntimeError("服务健康检查超时")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_server(data_path: str) -> tuple[subprocess.Popen, Client]:
    port = free_port()
    # -I 隔离模式：不信任数据目录，只用标准库；经启动器显式导入本地包，不依赖 cwd/PYTHONPATH
    launcher = os.path.join(REPO_ROOT, "run_server.py")
    proc = subprocess.Popen(
        [sys.executable, "-I", launcher,
         "--port", str(port), "--data", data_path],
        cwd=REPO_ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    client = Client(f"http://127.0.0.1:{port}")
    wait_healthy(client, proc)
    return proc, client


# ----------------------------------------------------------------------
# 主流程
# ----------------------------------------------------------------------
def main() -> int:
    workdir = tempfile.mkdtemp(prefix="courseware_demo_")
    data_path = os.path.join(workdir, "db.json")
    print(f"数据目录: {workdir}")

    proc, api = start_server(data_path)
    try:
        # 1) 初始课件：中英各三段，文本长度故意不一样
        step("1. 灌入双语文档（稳定编号 s1/s2/s3，两语长度不等）")
        seed = [
            {"lang": "zh", "seg_id": "s1", "text": "第一课：变量与赋值"},
            {"lang": "zh", "seg_id": "s2", "text": "变量在使用前必须先声明。"},
            {"lang": "zh", "seg_id": "s3", "text": "赋值语句把右边的值存入左边的变量。"},
            {"lang": "en", "seg_id": "s1", "text": "Lesson 1: Variables and Assignment"},
            {"lang": "en", "seg_id": "s2", "text": "Declare a variable before use."},
            {"lang": "en", "seg_id": "s3", "text": "Assignment stores the RHS value into the LHS variable."},
        ]
        _, out = api.post("/admin/seed", {"segments": seed}, expect=200)
        check(out["seeded"] == 6, "灌入 6 个段落")

        # 2) 两个提案改不同段，并行审批
        step("2. 提案 A 改 zh:s1、提案 B 改 zh:s2 —— 并行提交并行审批")
        _, pa = api.post("/proposals", {
            "mode": "single", "lang": "zh", "title": "修订 s1 标题",
            "items": [{"seg_id": "s1", "new_text": "第一课：变量、赋值与类型"}],
        }, expect=201)
        _, pb = api.post("/proposals", {
            "mode": "single", "lang": "zh", "title": "修订 s2 声明说明",
            "items": [{"seg_id": "s2", "new_text": "变量在首次使用前必须显式声明。"}],
        }, expect=201)
        check(pa["items"][0]["base_version"] == 1, "提案 A 快照基于 s1 v1（审批人看到提出时原文）")
        check(pb["items"][0]["base_text"] == "变量在使用前必须先声明。", "提案 B 保留提出时原文快照")

        barrier = threading.Barrier(2)
        results: dict[str, tuple] = {}

        def approve(pid: str) -> None:
            barrier.wait()  # 两个线程同时发起，制造真实交叠
            results[pid] = api.post(f"/proposals/{pid}/approve", {"approver": "reviewer-1"})

        t1, t2 = threading.Thread(target=approve, args=(pa["id"],)), threading.Thread(target=approve, args=(pb["id"],))
        t1.start(); t2.start(); t1.join(); t2.join()
        check(all(s == 200 for s, _ in results.values()), "两条无交叠提案并行审批均成功")
        _, doc = api.get("/doc")
        v = {(s["lang"], s["seg_id"]): s["version"] for s in doc["segments"]}
        check(v[("zh", "s1")] == 2 and v[("zh", "s2")] == 2, "两个不同段落各自升到 v2")

        # 3) 同一段两条提案，先落一个，另一个冲突
        step("3. 提案 C、D 同时改 en:s3 —— 先落 C，D 必须报原稿已动过")
        _, pc = api.post("/proposals", {
            "mode": "single", "lang": "en", "title": "C 改 s3",
            "items": [{"seg_id": "s3", "new_text": "Assignment copies the RHS value into the LHS variable."}],
        }, expect=201)
        _, pd = api.post("/proposals", {
            "mode": "single", "lang": "en", "title": "D 也改 s3",
            "items": [{"seg_id": "s3", "new_text": "An assignment puts the RHS value into the LHS variable."}],
        }, expect=201)
        api.post(f"/proposals/{pc['id']}/approve", {"approver": "reviewer-1"}, expect=200)

        status, conflict = api.post(f"/proposals/{pd['id']}/approve", {"approver": "reviewer-2"}, expect=409)
        check(conflict["error"]["code"] == "original_changed", "D 审批被拒：原稿已改动")
        c0 = conflict["error"]["details"]["conflicts"][0]
        check(c0["current_version"] == 2 and c0["changed_by_proposal"] == pc["id"],
              f"冲突明细指出现版 v2 且由 {pc['id']} 改动")
        _, pd_view = api.get(f"/proposals/{pd['id']}")
        check(pd_view["is_stale"] is True and pd_view["stale_items"][0]["reason"] == "original_changed",
              "提案详情明确标注 stale，审批人一眼可见原稿被动过")

        # 重新确认：基线对齐到现稿，并微调措辞
        _, pd2 = api.post(f"/proposals/{pd['id']}/reconfirm", {
            "items": [{"lang": "en", "seg_id": "s3",
                       "new_text": "An assignment evaluates the RHS and stores it in the LHS variable."}],
        }, expect=200)
        check(pd2["items"][0]["base_version"] == 2, "reconfirm 后基线对齐到当前 v2")
        check(pd2["is_stale"] is False, "冲突标记清除")
        api.post(f"/proposals/{pd['id']}/approve", {"approver": "reviewer-2"}, expect=200)
        _, doc = api.get("/doc")
        s3 = next(s for s in doc["segments"] if s["lang"] == "en" and s["seg_id"] == "s3")
        check(s3["version"] == 3, "D 落稿后 en:s3 升到 v3")

        # 4) 双语提案：缺项拒绝，完整提案两语一起变
        step("4. 双语提案：s9 一边缺段 -> 拒绝不留半套；s2 完整 -> 两语同时变更")
        status, half = api.post("/proposals", {
            "mode": "bilingual", "title": "半套双语提案",
            "items": [{"seg_id": "s9", "changes": {"zh": "不存在的中文段"}}],
        }, expect=400)
        check(half["error"]["code"] == "missing_counterpart", "缺项返回 missing_counterpart")
        check({(m["lang"], m["seg_id"]) for m in half["error"]["details"]["missing"]}
              == {("zh", "s9"), ("en", "s9")}, "缺项明细列出两语各自缺什么")
        _, proposals = api.get("/proposals?status=pending")
        check(not any(p["title"] == "半套双语提案" for p in proposals["proposals"]),
              "被拒提案没有落库，不存在半套数据")

        _, pe = api.post("/proposals", {
            "mode": "bilingual", "title": "s2 双语同步修订",
            "items": [{
                "seg_id": "s2",
                "changes": {
                    "zh": "变量在首次使用前必须显式声明，并标注类型。",
                    "en": "Declare every variable explicitly with a type before first use.",
                },
            }],
        }, expect=201)
        check(len(pe["items"]) == 2 and {i["lang"] for i in pe["items"]} == {"zh", "en"},
              "完整双语提案含中英两条且共享同一提案号")
        api.post(f"/proposals/{pe['id']}/approve", {"approver": "reviewer-1"}, expect=200)
        _, doc = api.get("/doc")
        vers = {(s["lang"], s["seg_id"]): s["version"] for s in doc["segments"]}
        check(vers[("zh", "s2")] == 3 and vers[("en", "s2")] == 2, "双语两版在同一次审批里一起落稿")

        # 5) 发布：幂等 + 旧稿冻结
        step("5. 发布 r1；重复同请求不另起一版；再落稿后发布 r2，旧版仍读冻结内容")
        _, rel1 = api.post("/releases", {"idempotency_key": "release-2026-12-08-1", "note": "首次公开"}, expect=200)
        check(rel1["deduped"] is False and rel1["release"]["release_no"] == "r1", "首次发布生成 r1")
        _, rel1b = api.post("/releases", {"idempotency_key": "release-2026-12-08-1", "note": "首次公开"}, expect=200)
        check(rel1b["deduped"] is True and rel1b["release"]["release_no"] == "r1",
              "同一发布请求重发被幂等拦截，不另起一版")

        # 再落一条提案但不发布
        _, pf = api.post("/proposals", {
            "mode": "single", "lang": "zh",
            "items": [{"seg_id": "s1", "new_text": "第一课：变量、赋值与类型（修订版）"}],
        }, expect=201)
        api.post(f"/proposals/{pf['id']}/approve", {"approver": "reviewer-1"}, expect=200)

        _, pub_before = api.get("/public")
        pub_s1 = next(s for s in pub_before["segments"] if s["lang"] == "zh" and s["seg_id"] == "s1")
        check(pub_s1["text"] == "第一课：变量、赋值与类型", "新落稿尚未发布，公开版仍是 r1 冻结的旧文")

        _, old_r1 = api.get("/releases/r1")
        old_s3 = next(s for s in old_r1["segments"] if s["lang"] == "en" and s["seg_id"] == "s3")
        check(old_s3["version"] == 3, "r1 快照保留发布时 en:s3 的 v3 固定内容")

        _, rel2 = api.post("/releases", {"idempotency_key": "release-2026-12-08-2"}, expect=200)
        check(rel2["release"]["release_no"] == "r2", "新幂等键生成 r2")
        _, pub_after = api.get("/public")
        pub_s1b = next(s for s in pub_after["segments"] if s["lang"] == "zh" and s["seg_id"] == "s1")
        check(pub_s1b["text"].endswith("（修订版）"), "r2 公开后新文字才出现")
        _, old_r1_again = api.get("/releases/r1")
        old_s1 = next(s for s in old_r1_again["segments"] if s["lang"] == "zh" and s["seg_id"] == "s1")
        check(old_s1["text"] == "第一课：变量、赋值与类型", "r1 旧稿不受 r2 影响，永远读发布时固定版本")

        # 6) explain：为什么这句公开版没变 + diff 留存
        step("6. explain 追溯：落稿未发布/待审批各自给出原因，diff 完整保留")
        _, pg = api.post("/proposals", {
            "mode": "single", "lang": "en",
            "items": [{"seg_id": "s1", "new_text": "Lesson 1: Variables, Assignment and Types"}],
        }, expect=201)
        # en:s1 只有待审批提案：原因应落在"还没落稿"
        _, ex = api.get("/explain/en/s1")
        check(any("待审批" in r for r in ex["reasons"]), "explain 说明 en:s1 的改动仍待审批、尚未落稿")
        check(any(t["proposal_id"] == pg["id"] and t["status"] == "pending"
                  for t in ex["touching_proposals"]),
              "explain 列出待审批提案，说明它还没落稿")
        # zh:s2 在 r2 之后又没有新改动——再造一条落稿未发布的变更，验证"冻结在旧版本"原因
        _, ph = api.post("/proposals", {
            "mode": "single", "lang": "zh",
            "items": [{"seg_id": "s2", "new_text": "变量在首次使用前必须显式声明、标注类型并赋初值。"}],
        }, expect=201)
        api.post(f"/proposals/{ph['id']}/approve", {"approver": "reviewer-1"}, expect=200)
        _, ex2b = api.get("/explain/zh/s2")
        check(any("冻结的是" in r for r in ex2b["reasons"]),
              "explain 说明 zh:s2 已落稿但公开版冻结在旧版本，需再次发布")
        s3_history = api.get("/explain/en/s3")[1]["change_history"]
        check(any(h["proposal_id"] == pc["id"] for h in s3_history),
              "历史流水可按段定位到具体审批记录（en:s3 能查到 C 的落稿）")
        diffs = [d for h in s3_history for d in h["diff"] if d.startswith(("+", "-")) and not d.startswith(("+++", "---"))]
        check(any("Assignment copies" in d for d in diffs), "段落差异以 unified diff 形式保留")

        # 7) 重启进程，数据全在
        step("7. 杀掉服务进程并重启，验证持久化（含待审批提案与全部历史）")
        proc.terminate()
        proc.wait(timeout=10)
        proc, api2 = start_server(data_path)
        _, pg_view = api2.get(f"/proposals/{pg['id']}")
        check(pg_view["status"] == "pending", "重启后待审批提案仍在且状态不变")
        _, ex2 = api2.get("/explain/en/s1")
        check(len(ex2["change_history"]) == len(ex["change_history"]), "重启后段落差异历史完整保留")
        _, audit = api2.get("/audit")
        types = {e["type"] for e in audit["events"]}
        check({"doc.seeded", "proposal.created", "proposal.rejected_missing",
               "proposal.conflict", "proposal.reconfirmed", "proposal.applied",
               "release.created", "release.dedup"} <= types,
              "重启后事件流水齐全（含缺项拒绝、冲突、重新确认、发布幂等记录）")
        _, rels = api2.get("/releases")
        check([r["release_no"] for r in rels["releases"]] == ["r1", "r2"], "两次发布记录重启后仍可查")
        _, r1_after = api2.get("/releases/r1")
        check(len(r1_after["segments"]) == 6, "r1 冻结的双语六段内容重启后原样可读")

    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()

    print(f"\n全部通过：{PASS} 项检查。数据文件保留在 {workdir}/db.json 可自行翻看。")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except AssertionError as exc:
        print(f"\n✗ {exc}", file=sys.stderr)
        raise SystemExit(1)
