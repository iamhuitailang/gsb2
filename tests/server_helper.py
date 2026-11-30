"""端到端测试的公共工具: 管理真实服务子进程与 HTTP 客户端。

测试起的是 `python -I -m proofservice.http_app` 真进程, 数据目录指向
临时目录, 因此重启用例验证的是真实的磁盘恢复路径。
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
# `python -I -m unittest discover -s tests` 只会把 tests/ 放进 sys.path,
# 这里显式补上仓库根, 才能 import proofservice 与本 helper。
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class ServerProcess:
    """一个跑在临时数据目录上的校样服务子进程。"""

    def __init__(self, data_dir: Path, generation_seconds: float = 0.5):
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.port = free_port()
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.proc: subprocess.Popen[bytes] | None = None
        self.generation_seconds = generation_seconds

    def start(self) -> "ServerProcess":
        env = os.environ.copy()
        env.update(
            {
                "PYTHONPATH": str(REPO_ROOT),
                "PROOF_HOST": "127.0.0.1",
                "PROOF_PORT": str(self.port),
                "PROOF_DATA_DIR": str(self.data_dir),
                "PROOF_GEN_SECONDS": str(self.generation_seconds),
                "PROOF_LOG_LEVEL": "INFO",
                "PYTHONUNBUFFERED": "1",
            }
        )
        # -P: cwd 不进 sys.path, 防止数据目录/工作目录里的同名模块注入;
        # 包路径通过显式 PYTHONPATH 提供(-I 会连 PYTHONPATH 一起忽略)。
        self.proc = subprocess.Popen(
            [sys.executable, "-P", "-m", "proofservice.http_app"],
            cwd=REPO_ROOT,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )
        self._wait_until_ready()
        return self

    def _wait_until_ready(self, timeout: float = 10.0) -> None:
        deadline = time.monotonic() + timeout
        last_error: Exception | None = None
        while time.monotonic() < deadline:
            if self.proc is not None and self.proc.poll() is not None:
                output = self.proc.stdout.read().decode("utf-8", "replace") if self.proc.stdout else ""
                raise RuntimeError(f"服务进程提前退出:\n{output}")
            try:
                self.request("GET", "/health")
                return
            except (urllib.error.URLError, ConnectionError) as exc:
                last_error = exc
                time.sleep(0.05)
        raise RuntimeError(f"服务未在 {timeout}s 内就绪: {last_error}")

    def stop(self) -> str:
        """优雅停止(SIGTERM), 返回进程日志。"""
        assert self.proc is not None
        proc = self.proc
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        output = proc.stdout.read().decode("utf-8", "replace") if proc.stdout else ""
        if proc.stdout is not None:
            proc.stdout.close()
        self.proc = None
        return output

    def kill(self) -> str:
        """模拟崩溃: SIGKILL, 不给任何清理机会。"""
        assert self.proc is not None
        proc = self.proc
        proc.kill()
        proc.wait()
        output = proc.stdout.read().decode("utf-8", "replace") if proc.stdout else ""
        if proc.stdout is not None:
            proc.stdout.close()
        self.proc = None
        return output

    # ---- HTTP 客户端 ---------------------------------------------------------

    def request(
        self,
        method: str,
        path: str,
        body: dict | None = None,
        expect: int | None = None,
    ) -> tuple[int, dict | str]:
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
                raw = resp.read()
                status = resp.status
                content_type = resp.headers.get("Content-Type", "")
                result: dict | str = (
                    json.loads(raw.decode("utf-8"))
                    if "application/json" in content_type
                    else raw.decode("utf-8")
                )
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            status = exc.code
            try:
                result = json.loads(raw.decode("utf-8"))
            except json.JSONDecodeError:
                result = raw.decode("utf-8", "replace")
        if expect is not None and status != expect:
            raise AssertionError(
                f"{method} {path} 期望状态码 {expect}, 实际 {status}: {result}"
            )
        return status, result

    def submit(
        self,
        client_id: str,
        request_id: str,
        text: str,
        hold: bool = False,
        expect: int | None = None,
    ) -> tuple[int, dict]:
        return self.request(
            "POST",
            "/tasks",
            {"client_id": client_id, "request_id": request_id,
             "text": text, "hold": hold},
            expect=expect,
        )

    def get_task(self, task_id: str) -> dict:
        _, payload = self.request("GET", f"/tasks/{task_id}", expect=200)
        return payload  # type: ignore[return-value]

    def wait_for_status(
        self, task_id: str, statuses: tuple[str, ...], timeout: float = 10.0
    ) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            task = self.get_task(task_id)
            if task["status"] in statuses:
                return task
            time.sleep(0.05)
        raise AssertionError(
            f"任务 {task_id} 在 {timeout}s 内未进入 {statuses}, "
            f"当前: {self.get_task(task_id)}"
        )

    def result_path(self, task_id: str) -> Path:
        return self.data_dir / "results" / f"{task_id}.txt"
