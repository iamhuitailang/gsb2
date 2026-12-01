"""固定用例 —— 服务层。

覆盖需求点:
* 识别值命中 / 不命中(含跨语言抵用被拒绝);
* 改某一纸型设置只影响该纸型, 旧内容保持完整;
* 两种语言并行请求只生成各自一份(single-flight);
* 重新生成中断后可重试, 失败不留半成品;
* 重启后有效版本仍可查询;
* 实际文本与识别值的对应关系可独立复算核对。
"""

from __future__ import annotations

import os
import tempfile
import threading
import unittest
from typing import Any, Callable, Dict, List, Optional

from tests import _bootstrap  # noqa: F401  导入即完成 sys.path 引导

from catalog_preview import PreviewService, compute_tag
from catalog_preview.errors import GenerationError, NotFoundError


class ControlledGenerator:
    """可阻塞、可按计划失败的生成器, 用于并发与中断测试。"""

    def __init__(
        self,
        fail_times: int = 0,
        before_generation: Optional[Callable[[], None]] = None,
    ) -> None:
        self.fail_times = fail_times
        self.calls: List[tuple] = []
        self._lock = threading.Lock()
        self._before = before_generation

    def generate(self, catalog: str, paper: str, language: str,
                 settings: Dict[str, object], revision: int) -> str:
        if self._before is not None:
            self._before()
        with self._lock:
            self.calls.append((catalog, paper, language, revision))
            should_fail = self.fail_times > 0
            if should_fail:
                self.fail_times -= 1
        if should_fail:
            raise GenerationError("注入故障: 模拟生成中断")
        # 与默认生成器保持同样的确定性结构。
        lines = [
            f"catalog={catalog}",
            f"paper={paper}",
            f"language={language}",
            f"orientation={settings.get('orientation')}",
            f"margin_mm={settings.get('margin_mm')}",
            f"line_spacing={settings.get('line_spacing')}",
            f"revision={revision}",
        ]
        return "\n".join(lines) + "\n"


class ServiceTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = self._tmp.name
        self.service = PreviewService(self.data_dir)
        self.service.seed_catalog("C001")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    # ------------------------------------------------------------------
    def test_hit_and_miss(self) -> None:
        """携带正确识别值 -> usable; 乱填的值 -> 不命中, 返回新内容。"""
        first = self.service.get_preview("C001", "A4", "zh")
        self.assertTrue(first.content)
        self.assertFalse(first.usable)  # 首次请求没带 tag

        hit = self.service.get_preview("C001", "A4", "zh", client_tag=first.tag)
        self.assertTrue(hit.usable)
        self.assertEqual(hit.tag, first.tag)
        self.assertEqual(hit.content, first.content)

        miss = self.service.get_preview("C001", "A4", "zh", client_tag="deadbeef")
        self.assertFalse(miss.usable)
        self.assertEqual(miss.tag, first.tag)  # 内容未变, 识别值本身不变

    def test_tag_corresponds_to_actual_text(self) -> None:
        """识别值必须能用 (条件 + 实际文本) 独立复算出来。"""
        for paper in ("A4", "A3"):
            for language in ("zh", "en"):
                result = self.service.get_preview("C001", paper, language)
                recomputed = compute_tag(
                    "C001", paper, language,
                    result.settings_revision, result.content,
                )
                self.assertEqual(
                    recomputed, result.tag,
                    f"{paper}/{language} 的识别值与实际文本不对应",
                )

    def test_cross_language_tag_cannot_be_reused(self) -> None:
        """改语言后, 另一语言的识别值不能抵用, 且两个 tag 机制上不同。"""
        zh = self.service.get_preview("C001", "A4", "zh")
        en = self.service.get_preview("C001", "A4", "en")
        self.assertNotEqual(zh.tag, en.tag)
        self.assertNotEqual(zh.content, en.content)

        # 拿中文的 tag 去请求英文版: 必然不可用。
        en_with_zh_tag = self.service.get_preview(
            "C001", "A4", "en", client_tag=zh.tag,
        )
        self.assertFalse(en_with_zh_tag.usable)

        # 反方向同样不成立。
        zh_with_en_tag = self.service.get_preview(
            "C001", "A4", "zh", client_tag=en.tag,
        )
        self.assertFalse(zh_with_en_tag.usable)

        # 直接对英文条件复算中文 tag, 确认条件本身参与了哈希。
        forged = compute_tag(
            "C001", "A4", "zh", zh.settings_revision, en.content,
        )
        self.assertNotEqual(forged, en.tag)

    def test_paper_settings_change_only_affects_that_paper(self) -> None:
        """改 A4 设置: A4 两语言失效并产生新 tag; A3 完全不动。"""
        a4_zh = self.service.get_preview("C001", "A4", "zh")
        a4_en = self.service.get_preview("C001", "A4", "en")
        a3_zh = self.service.get_preview("C001", "A3", "zh")
        a3_en = self.service.get_preview("C001", "A3", "en")

        new_revision = self.service.update_paper_settings(
            "C001", "A4",
            {"orientation": "portrait", "margin_mm": 30, "line_spacing": 1.8},
        )
        self.assertEqual(new_revision, a4_zh.settings_revision + 1)

        new_a4_zh = self.service.get_preview("C001", "A4", "zh")
        new_a4_en = self.service.get_preview("C001", "A4", "en")
        self.assertNotEqual(new_a4_zh.tag, a4_zh.tag)
        self.assertNotEqual(new_a4_en.tag, a4_en.tag)
        self.assertEqual(new_a4_zh.settings_revision, new_revision)
        self.assertIn("30", new_a4_zh.content)  # 新设置进入了新内容

        # A3 的识别值与内容保持不变, 旧缓存继续可用。
        same_a3_zh = self.service.get_preview("C001", "A3", "zh", client_tag=a3_zh.tag)
        same_a3_en = self.service.get_preview("C001", "A3", "en", client_tag=a3_en.tag)
        self.assertTrue(same_a3_zh.usable)
        self.assertTrue(same_a3_en.usable)
        self.assertEqual(same_a3_zh.tag, a3_zh.tag)

        # 旧 blob 文件仍在, 旧内容完整可读(直接从存储验证)。
        old_blob = os.path.join(self.data_dir, "blobs", f"{a4_zh.tag}.txt")
        self.assertTrue(os.path.isfile(old_blob))
        with open(old_blob, encoding="utf-8") as f:
            self.assertEqual(f.read(), a4_zh.content)

    def test_old_cache_still_usable_until_regeneration_observed(self) -> None:
        """设置变更后、新请求触发重生成前, 旧识别值指向的旧内容仍完整。"""
        old = self.service.get_preview("C001", "A4", "zh")
        self.service.update_paper_settings(
            "C001", "A4",
            {"orientation": "portrait", "margin_mm": 99, "line_spacing": 2.0},
        )
        versions = {
            (v["paper"], v["language"]): v
            for v in self.service.list_versions("C001")
        }
        self.assertTrue(versions[("A4", "zh")]["stale"])
        self.assertFalse(versions[("A3", "zh")]["stale"])

        # 触发一次新读取 -> 看到新识别值。
        new = self.service.get_preview("C001", "A4", "zh")
        self.assertNotEqual(new.tag, old.tag)
        self.assertFalse(new.usable)
        # 旧 tag 此刻被服务端判为不可继续使用。
        again = self.service.get_preview("C001", "A4", "zh", client_tag=old.tag)
        self.assertFalse(again.usable)

    def test_two_languages_parallel_cache_miss_generation(self) -> None:
        """两语言在无缓存状态下同时首读: 各生成一次, 互不串用。"""
        with tempfile.TemporaryDirectory() as fresh_dir:
            # 先用正常生成器落盘, 再删掉 blob 并重启服务, 模拟全部版本待生成。
            bootstrap = PreviewService(fresh_dir)
            bootstrap.seed_catalog("C005")
            blob_dir = os.path.join(fresh_dir, "blobs")
            for name in os.listdir(blob_dir):
                os.unlink(os.path.join(blob_dir, name))

            generator = ControlledGenerator()
            svc = PreviewService(fresh_dir, generator=generator)

            results: Dict[str, Any] = {}
            errors: List[BaseException] = []
            barrier = threading.Barrier(2)

            def worker(language: str) -> None:
                try:
                    barrier.wait()
                    results[language] = svc.get_preview("C005", "A4", language)
                except BaseException as exc:  # noqa: BLE001
                    errors.append(exc)

            t_zh = threading.Thread(target=worker, args=("zh",))
            t_en = threading.Thread(target=worker, args=("en",))
            t_zh.start(); t_en.start()
            t_zh.join(); t_en.join()

            self.assertEqual(errors, [])
            self.assertEqual(len(generator.calls), 2)
            self.assertEqual({c[2] for c in generator.calls}, {"zh", "en"})
            self.assertNotEqual(results["zh"].tag, results["en"].tag)
            self.assertIn("language=zh", results["zh"].content)
            self.assertIn("language=en", results["en"].content)

    def test_concurrent_requests_share_single_generation(self) -> None:
        """同一版本两个并发请求: 只产生一份预览(single-flight)。"""
        with tempfile.TemporaryDirectory() as fresh_dir:
            entered = threading.Event()
            release = threading.Event()

            def before() -> None:
                entered.set()
                release.wait(timeout=5)

            generator = ControlledGenerator(before_generation=before)
            svc = PreviewService(fresh_dir, generator=generator)
            svc.seed_catalog("C003")
            # seed 已生成并缓存; 制造一次设置变更让该版本重新进入待生成。
            svc.update_paper_settings(
                "C003", "A4",
                {"orientation": "portrait", "margin_mm": 12, "line_spacing": 1.2},
            )

            results: List[Any] = []
            errors: List[BaseException] = []

            def worker() -> None:
                try:
                    results.append(svc.get_preview("C003", "A4", "zh"))
                except BaseException as exc:  # noqa: BLE001
                    errors.append(exc)

            t1 = threading.Thread(target=worker)
            t2 = threading.Thread(target=worker)
            t1.start(); t2.start()
            self.assertTrue(entered.wait(timeout=5))
            release.set()
            t1.join(); t2.join()

            self.assertEqual(errors, [])
            # seed 1 次 + 变更后并发首读只合并生成 1 次。
            post_change_calls = [c for c in generator.calls if c[3] == 2]
            self.assertEqual(len(post_change_calls), 1, "并发生成没有被合并")
            self.assertEqual(len(results), 2)
            self.assertEqual(results[0].tag, results[1].tag)

    def test_generation_interruption_then_retry_succeeds(self) -> None:
        """重新生成中断: 首次失败可重试, 成功后恢复, 且不留半成品。"""
        with tempfile.TemporaryDirectory() as fresh_dir:
            # 先用正常生成器完成 seed, 再换上带故障配额的生成器,
            # 保证故障只发生在设置变更后的重新生成阶段。
            svc = PreviewService(fresh_dir)
            svc.seed_catalog("C004")
            before = svc.get_preview("C004", "A4", "zh")
            svc.update_paper_settings(
                "C004", "A4",
                {"orientation": "portrait", "margin_mm": 40, "line_spacing": 1.6},
            )

            failing = ControlledGenerator(fail_times=1)
            svc = PreviewService(fresh_dir, generator=failing)

            with self.assertRaises(GenerationError):
                svc.get_preview("C004", "A4", "zh")
            # 失败后没有留下 .tmp 半成品, 且旧 blob 完好。
            blob_dir = os.path.join(fresh_dir, "blobs")
            self.assertEqual(
                [f for f in os.listdir(blob_dir) if f.endswith(".tmp")], []
            )
            self.assertTrue(
                os.path.isfile(os.path.join(blob_dir, f"{before.tag}.txt"))
            )

            # 任务状态已清除, 重试成功。
            after = svc.get_preview("C004", "A4", "zh")
            self.assertNotEqual(after.tag, before.tag)
            self.assertEqual(
                compute_tag("C004", "A4", "zh", after.settings_revision, after.content),
                after.tag,
            )
            # 旧 tag 已失效。
            stale_hit = svc.get_preview("C004", "A4", "zh", client_tag=before.tag)
            self.assertFalse(stale_hit.usable)

    def test_restart_keeps_valid_versions(self) -> None:
        """重启服务: 已生成的有效版本与识别值原样可查。"""
        zh = self.service.get_preview("C001", "A4", "zh")
        en = self.service.get_preview("C001", "A3", "en")

        revived = PreviewService(self.data_dir)
        again_zh = revived.get_preview("C001", "A4", "zh", client_tag=zh.tag)
        again_en = revived.get_preview("C001", "A3", "en", client_tag=en.tag)
        self.assertTrue(again_zh.usable)
        self.assertTrue(again_en.usable)
        self.assertEqual(again_zh.content, zh.content)
        self.assertEqual(again_en.tag, en.tag)

        versions = revived.list_versions("C001")
        self.assertEqual(len(versions), 4)
        self.assertTrue(all(v["ready"] for v in versions))

    def test_unknown_catalog_paper_language(self) -> None:
        with self.assertRaises(NotFoundError):
            self.service.get_preview("NOPE", "A4", "zh")
        with self.assertRaises(NotFoundError):
            self.service.get_preview("C001", "A5", "zh")
        with self.assertRaises(NotFoundError):
            self.service.get_preview("C001", "A4", "fr")
        with self.assertRaises(NotFoundError):
            self.service.update_paper_settings("C001", "A5", {"x": 1})


if __name__ == "__main__":
    unittest.main(verbosity=2)
