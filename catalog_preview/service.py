"""样册预览核心服务。

职责:
1. 按(样册, 纸型, 语言)返回预览文本与识别值;
2. 携带已有识别值查询时, 只有内容和请求条件都一致才标记 usable;
3. 修改某纸型设置时只让该纸型的版本失效, 其它纸型不动;
4. 同一版本的并发生成请求合并为一次(single-flight), 失败后可重试;
5. 所有结果落盘, 重启后仍可查询。
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Any, Dict, List, Optional

from .errors import GenerationError, NotFoundError, PreviewError
from .generator import PreviewGenerator, default_settings
from .identity import compute_tag
from .storage import BlobStore, MetaStore, version_key

SUPPORTED_LANGUAGES = ("zh", "en")

# 设置在生成过程中又被改动时, 最多基于新设置重做的次数。
_MAX_GENERATION_ATTEMPTS = 10


@dataclass
class PreviewResult:
    catalog: str
    paper: str
    language: str
    tag: str
    content: str
    settings_revision: int
    # 调用方携带的识别值与当前条件+内容完全一致时为 True。
    usable: bool
    # 当前指针落后于纸型设置版本(本次返回的是旧内容)时为 True。
    stale: bool

    def to_dict(self) -> Dict[str, Any]:
        return {
            "catalog": self.catalog,
            "paper": self.paper,
            "language": self.language,
            "tag": self.tag,
            "content": self.content,
            "settings_revision": self.settings_revision,
            "usable": self.usable,
            "stale": self.stale,
        }


class _GenerationJob:
    """一次进行中的生成任务, 供并发请求共享。"""

    def __init__(self) -> None:
        self.event = threading.Event()
        self.success: bool = False
        self.error: Optional[BaseException] = None
        # 成功时回填 (tag, content, revision)。
        self.tag: Optional[str] = None
        self.content: Optional[str] = None
        self.revision: Optional[int] = None


class PreviewService:
    def __init__(
        self,
        data_dir: str,
        generator: Optional[Any] = None,
    ):
        self._meta_store = MetaStore(data_dir)
        self._blobs = BlobStore(data_dir)
        self._generator = generator or PreviewGenerator()
        self._lock = threading.RLock()
        # key: (catalog, paper, language) -> 进行中的生成任务
        self._inflight: Dict[tuple[str, str, str], _GenerationJob] = {}
        self._data = self._meta_store.load()
        self._prune_missing_blobs()

    # ------------------------------------------------------------------
    # 样册与设置
    # ------------------------------------------------------------------
    def seed_catalog(self, catalog: str) -> None:
        """登记样册及其两种纸型的初始设置, 并预生成全部 4 个样例版本。"""
        with self._lock:
            catalogs = self._data["catalogs"]
            if catalog in catalogs:
                return
            catalogs[catalog] = {
                "papers": {
                    paper: {"revision": 1, "settings": dict(settings)}
                    for paper, settings in default_settings().items()
                },
                "versions": {},
            }
            self._persist_locked()
        for paper in ("A4", "A3"):
            for language in SUPPORTED_LANGUAGES:
                self.get_preview(catalog, paper, language)

    def update_paper_settings(
        self, catalog: str, paper: str, settings: Dict[str, object]
    ) -> int:
        """修改某一纸型的设置。

        只递增该纸型的 revision 并替换设置; 该纸型下各语言的旧指针保留
        (旧 blob 仍可读), 但因 revision 落后而失效。其它纸型完全不受影响。
        返回新的设置版本号。
        """
        with self._lock:
            cat = self._require_catalog_locked(catalog)
            if paper not in cat["papers"]:
                raise NotFoundError(f"样册 {catalog} 没有纸型 {paper}")
            paper_state = cat["papers"][paper]
            paper_state["revision"] = int(paper_state["revision"]) + 1
            paper_state["settings"] = dict(settings)
            self._persist_locked()
            return int(paper_state["revision"])

    def list_versions(self, catalog: str) -> List[Dict[str, Any]]:
        """列出样册下所有(纸型, 语言)版本的当前状态。"""
        with self._lock:
            cat = self._require_catalog_locked(catalog)
            result: List[Dict[str, Any]] = []
            for paper, paper_state in cat["papers"].items():
                current_revision = int(paper_state["revision"])
                for language in SUPPORTED_LANGUAGES:
                    entry = cat["versions"].get(version_key(paper, language))
                    if entry is None:
                        result.append({
                            "catalog": catalog,
                            "paper": paper,
                            "language": language,
                            "ready": False,
                            "stale": True,
                            "settings_revision": current_revision,
                        })
                        continue
                    tag = entry["tag"]
                    result.append({
                        "catalog": catalog,
                        "paper": paper,
                        "language": language,
                        "ready": True,
                        "stale": int(entry["settings_revision"]) < current_revision,
                        "tag": tag,
                        "settings_revision": int(entry["settings_revision"]),
                        "current_settings_revision": current_revision,
                    })
            return result

    # ------------------------------------------------------------------
    # 预览查询
    # ------------------------------------------------------------------
    def get_preview(
        self,
        catalog: str,
        paper: str,
        language: str,
        client_tag: Optional[str] = None,
    ) -> PreviewResult:
        if language not in SUPPORTED_LANGUAGES:
            raise NotFoundError(f"不支持的语言: {language}")
        key = (catalog, paper, language)

        # 快速路径: 已有与当前设置一致的版本, 无需等待写锁外的重活。
        with self._lock:
            cat = self._require_catalog_locked(catalog)
            if paper not in cat["papers"]:
                raise NotFoundError(f"样册 {catalog} 没有纸型 {paper}")
            current_revision = int(cat["papers"][paper]["revision"])
            entry = cat["versions"].get(version_key(paper, language))
            if entry is not None and int(entry["settings_revision"]) == current_revision:
                content = self._blobs.read(entry["tag"])
                return self._build_result(
                    catalog, paper, language, entry["tag"], content,
                    int(entry["settings_revision"]), client_tag, stale=False,
                )

        # 需要(重新)生成, 合并并发请求。
        return self._generate_with_singleflight(
            key, catalog, paper, language, client_tag,
        )

    def _generate_with_singleflight(
        self,
        key: tuple[str, str, str],
        catalog: str,
        paper: str,
        language: str,
        client_tag: Optional[str],
    ) -> PreviewResult:
        attempts = 0
        while True:
            attempts += 1
            if attempts > _MAX_GENERATION_ATTEMPTS:
                raise GenerationError("设置变更过于频繁, 生成始终追不上最新设置")

            with self._lock:
                cat = self._require_catalog_locked(catalog)
                current_revision = int(cat["papers"][paper]["revision"])
                entry = cat["versions"].get(version_key(paper, language))

                # 等待期间别的请求可能已经生成好了。
                if entry is not None and int(entry["settings_revision"]) == current_revision:
                    content = self._blobs.read(entry["tag"])
                    return self._build_result(
                        catalog, paper, language, entry["tag"], content,
                        current_revision, client_tag, stale=False,
                    )

                existing = self._inflight.get(key)
                if existing is None:
                    job = _GenerationJob()
                    self._inflight[key] = job
                    is_leader = True
                    settings_snapshot = dict(cat["papers"][paper]["settings"])
                    revision_snapshot = current_revision
                else:
                    job = existing
                    is_leader = False

            if not is_leader:
                # 跟随者: 等领头请求的生成结果, 不重复生成。
                job.event.wait()
                if not job.success:
                    # 领头失败: 任务已被清除, 下一轮重试(本请求也可成为新领头)。
                    continue
                with self._lock:
                    cat_now = self._require_catalog_locked(catalog)
                    latest_revision = int(cat_now["papers"][paper]["revision"])
                    if latest_revision != job.revision:
                        # 等待期间设置又变了, 需要基于新设置再来一轮。
                        continue
                    content = self._blobs.read(job.tag)  # type: ignore[arg-type]
                    return self._build_result(
                        catalog, paper, language, job.tag, content,  # type: ignore[arg-type]
                        job.revision, client_tag, stale=False,  # type: ignore[arg-type]
                    )

            # 领头: 执行实际生成。任何退出路径都必须唤醒跟随者并清理任务。
            try:
                content = self._generator.generate(
                    catalog, paper, language,
                    settings_snapshot, revision_snapshot,
                )
                tag = compute_tag(
                    catalog, paper, language, revision_snapshot, content,
                )
                with self._lock:
                    self._blobs.write(tag, content)
                    cat = self._require_catalog_locked(catalog)
                    latest_revision = int(cat["papers"][paper]["revision"])
                    if latest_revision != revision_snapshot:
                        # 生成期间设置又被修改: blob 已落盘但不移动指针,
                        # 下一轮按新设置重做。
                        job.success = False
                        job.error = GenerationError("生成期间设置已变更")
                        self._inflight.pop(key, None)
                        job.event.set()
                        continue
                    cat["versions"][version_key(paper, language)] = {
                        "tag": tag,
                        "settings_revision": revision_snapshot,
                    }
                    self._persist_locked()
                    job.success = True
                    job.tag = tag
                    job.content = content
                    job.revision = revision_snapshot
                    self._inflight.pop(key, None)
                    job.event.set()
                return self._build_result(
                    catalog, paper, language, tag, content,
                    revision_snapshot, client_tag, stale=False,
                )
            except Exception as exc:
                # 失败(含可重试的 GenerationError): 清除任务, 唤醒跟随者。
                # 下次请求会成为新领头重试, 不会被残留任务永久阻塞。
                with self._lock:
                    self._inflight.pop(key, None)
                job.success = False
                job.error = exc
                job.event.set()
                if isinstance(exc, GenerationError):
                    raise
                raise GenerationError(f"预览生成失败: {exc}") from exc

    # ------------------------------------------------------------------
    # 内部工具
    # ------------------------------------------------------------------
    def _build_result(
        self,
        catalog: str,
        paper: str,
        language: str,
        tag: str,
        content: str,
        revision: int,
        client_tag: Optional[str],
        stale: bool,
    ) -> PreviewResult:
        # 识别值本身已绑定条件与内容; 这里再用同样的输入重算一遍核对,
        # 保证返回的 tag 与实际文本严格对应(也便于测试对照)。
        expected = compute_tag(catalog, paper, language, revision, content)
        if expected != tag:
            raise PreviewError(
                f"识别值与内容不一致: 期望 {expected}, 实际 {tag}"
            )
        return PreviewResult(
            catalog=catalog,
            paper=paper,
            language=language,
            tag=tag,
            content=content,
            settings_revision=revision,
            usable=(client_tag is not None and client_tag == tag),
            stale=stale,
        )

    def _require_catalog_locked(self, catalog: str) -> Dict[str, Any]:
        cat = self._data["catalogs"].get(catalog)
        if cat is None:
            raise NotFoundError(f"样册不存在: {catalog}")
        return cat

    def _persist_locked(self) -> None:
        self._meta_store.save(self._data)

    def _prune_missing_blobs(self) -> None:
        """重启时丢弃指向缺失 blob 的指针; 有效版本原样保留。"""
        removed = 0
        for catalog, cat in self._data["catalogs"].items():
            versions = cat.get("versions", {})
            dead = [
                key for key, entry in versions.items()
                if not self._blobs.exists(entry["tag"])
            ]
            for key in dead:
                del versions[key]
                removed += 1
        if removed:
            self._meta_store.save(self._data)
