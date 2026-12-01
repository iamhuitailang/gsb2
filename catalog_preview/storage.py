"""持久化层: 内容寻址的预览 blob + 原子写入的元数据指针。

目录结构::

    <data_dir>/
        meta.json                 指针与设置版本
        blobs/<tag>.txt           按识别值命名的不可变预览内容

不可变 blob 不会被删除或覆盖, 因此一次已经完成的读取结果始终对应一份
完整的旧内容; 重新生成只会产生新的 blob 并移动指针。
"""

from __future__ import annotations

import json
import os
import tempfile
from typing import Any, Dict, Optional


class BlobStore:
    """按识别值存取预览文本。"""

    def __init__(self, data_dir: str):
        self._blob_dir = os.path.join(data_dir, "blobs")
        os.makedirs(self._blob_dir, exist_ok=True)

    def path_of(self, tag: str) -> str:
        return os.path.join(self._blob_dir, f"{tag}.txt")

    def exists(self, tag: str) -> bool:
        return os.path.isfile(self.path_of(tag))

    def read(self, tag: str) -> str:
        with open(self.path_of(tag), "r", encoding="utf-8") as f:
            return f.read()

    def write(self, tag: str, content: str) -> None:
        """写入 blob。先写临时文件再原子替换, 失败不会留下半截内容。"""
        final_path = self.path_of(tag)
        fd, tmp_path = tempfile.mkstemp(
            prefix=f".{tag}.", suffix=".tmp", dir=self._blob_dir
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(content)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_path, final_path)
        except BaseException:
            # 生成中断时清理临时文件, 不留半成品。
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
            raise


class MetaStore:
    """meta.json 的读写, 所有写操作都是原子替换。"""

    def __init__(self, data_dir: str):
        self._path = os.path.join(data_dir, "meta.json")
        os.makedirs(data_dir, exist_ok=True)

    def load(self) -> Dict[str, Any]:
        if not os.path.isfile(self._path):
            return {"catalogs": {}}
        with open(self._path, "r", encoding="utf-8") as f:
            data = json.load(f)
        data.setdefault("catalogs", {})
        return data

    def save(self, data: Dict[str, Any]) -> None:
        fd, tmp_path = tempfile.mkstemp(
            prefix=".meta.", suffix=".tmp",
            dir=os.path.dirname(self._path),
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2, sort_keys=True)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_path, self._path)
        except BaseException:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
            raise


def version_key(paper: str, language: str) -> str:
    return f"{paper}|{language}"


def split_version_key(key: str) -> Optional[tuple[str, str]]:
    parts = key.split("|", 1)
    if len(parts) != 2:
        return None
    return parts[0], parts[1]
