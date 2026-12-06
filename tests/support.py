"""测试辅助：以子进程方式启停真实 HTTP 服务，并用 urllib 发请求。"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlencode

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class ServerProcess:
    """一个跑在子进程里的真实服务，数据落在独立的临时 db 文件上。"""

    def __init__(self, tmp_dir: str, *, seed: bool = True):
        self.db_path = os.path.join(tmp_dir, "revision.db")
        self.port = free_port()
        self.base_url = f"http://127.0.0.1:{self.port}"
        env = dict(os.environ)
        env["REVISION_DB"] = self.db_path
        env["REVISION_PORT"] = str(self.port)
        env["REVISION_HOST"] = "127.0.0.1"
        env["REVISION_SEED"] = "1" if seed else "0"
        self.proc = subprocess.Popen(
            [sys.executable, "-m", "app.main"],
            cwd=REPO_ROOT,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )

    def start(self) -> "ServerProcess":
        deadline = time.time() + 10
        while time.time() < deadline:
            if self.proc.poll() is not None:
                output = self.proc.stdout.read() if self.proc.stdout else ""
                raise RuntimeError(f"服务进程提前退出:\n{output}")
            try:
                self.request("GET", "/health")
                return self
            except OSError:
                time.sleep(0.05)
        self.stop()
        raise RuntimeError("服务在 10 秒内没有就绪")

    def stop(self) -> None:
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        if self.proc.stdout is not None:
            self.proc.stdout.close()

    def restart(self) -> "ServerProcess":
        """用同一个 db 文件重启，验证持久化。"""
        self.stop()
        restarted = ServerProcess.__new__(ServerProcess)
        restarted.db_path = self.db_path
        restarted.port = self.port
        restarted.base_url = self.base_url
        env = dict(os.environ)
        env.update({
            "REVISION_DB": self.db_path,
            "REVISION_PORT": str(self.port),
            "REVISION_HOST": "127.0.0.1",
            "REVISION_SEED": "1",
        })
        restarted.proc = subprocess.Popen(
            [sys.executable, "-m", "app.main"],
            cwd=REPO_ROOT,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        return restarted.start()

    def request(self, method: str, path: str, body: dict | None = None):
        data = None
        headers = {"Accept": "application/json"}
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"
        req = urllib.request.Request(
            self.base_url + path, data=data, headers=headers, method=method
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def get(self, path: str):
        return self.request("GET", path)

    def post(self, path: str, body: dict):
        return self.request("POST", path, body)

    def read_revisions(self, doc_id: str, after: int, limit: int = 20):
        query = urlencode({"after": after, "limit": limit})
        return self.get(f"/documents/{doc_id}/revisions?{query}")


def drain_all(server: ServerProcess, doc_id: str, page_size: int = 2, start_after: int = 0):
    """模拟编辑器从某个位置开始，一页页把变动读完。

    返回 (收集到的修订列表, 最终位置, 是否遇到过快照重置, 拼出的全文)。
    正常情况下每条修订自带 content，直接顺序覆盖即可；遇到快照重置时，
    以快照全文（内容截至 new_after）为起点，只拼接其后的修订。
    """
    after = start_after
    seen = []
    got_reset = False
    base_text = ""
    base_seq = 0
    for _ in range(1000):  # 兜底，防止测试自身死循环
        status, page = server.read_revisions(doc_id, after, page_size)
        assert status == 200, page
        if page.get("reset"):
            # 旧位置过期：用服务端给的完整快照替换本地状态，并跳到新位置继续
            got_reset = True
            base_text = page["snapshot"]
            base_seq = page["new_after"]
            seen = []
            after = page["new_after"]
            continue
        seen.extend(page["revisions"])
        after = page["next_after"]
        if not page["has_more"]:
            break
    else:
        raise AssertionError("分页读取超过 1000 轮仍未结束")

    text = base_text
    for revision in seen:  # 重置后 seen 只含 seq > base_seq 的修订
        assert revision["seq"] > base_seq
        text = revision["content"]
    return seen, after, got_reset, text
