"""领域规则与批次语义测试：帧段映射、预览、确认、冲突、重启持久化。"""

from __future__ import annotations

import contextlib
import io
import tempfile
import threading
import unittest
from pathlib import Path

from film import seed
from film import cli as film_cli
from film.service import FilmService
from film.state import ConflictError, DomainError, NotFoundError
from film.store import Store


class DomainFixtureTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "test.db"
        self.svc = FilmService(db_path=str(self.db))

    def tearDown(self) -> None:
        self.svc.close()
        self.tmp.cleanup()

    def test_anchor_fixture_matches_prompt(self) -> None:
        """题面第 5 条的固定锚点：R1 帧9=第3页，R2 帧1=第3页。"""
        f9 = self.svc.frame_lookup(seed.REEL_R1, 9, "B1")
        f1 = self.svc.frame_lookup(seed.REEL_R2, 1, "B1")
        self.assertEqual(f9["page"], 3)
        self.assertEqual(f1["page"], 3)
        self.assertEqual(f9["segment"]["segment_id"], "R1-S3")
        self.assertEqual(f1["segment"]["segment_id"], "R2-S1")

    def test_missing_segment_keeps_frame_position_and_legacy_code(self) -> None:
        f5 = self.svc.frame_lookup("R1", 5, "B1")
        self.assertEqual(f5["frame_status"], "missing")
        self.assertEqual(f5["page"], 5)
        self.assertEqual(f5["legacy_code"], "CZ-46875/R1/F05")
        missing = self.svc.missing_list("B1")
        labels = {r["frame_label"]: r for r in missing["records"]}
        for n in range(3, 9):
            self.assertIn(f"R1:F{n:02d}", labels)
            self.assertTrue(labels[f"R1:F{n:02d}"]["preserved_position"])

    def test_b1_preference_is_r1f9_with_two_copies(self) -> None:
        page = self.svc.page_lookup(seed.BOOK_ID, 3, "B1")
        self.assertEqual(page["copy_count"], 2)
        self.assertEqual(page["preferred"]["copy_id"], seed.COPY_R1F9)
        self.assertEqual(
            [c["copy_id"] for c in page["copies"]],
            [seed.COPY_R1F9, seed.COPY_R2F1],
        )
        self.assertEqual(page["other_copies"][0]["copy_id"], seed.COPY_R2F1)

    def test_frame_out_of_range_is_404(self) -> None:
        with self.assertRaises(NotFoundError):
            self.svc.frame_lookup("R1", 99, "B1")
        with self.assertRaises(NotFoundError):
            self.svc.page_lookup(seed.BOOK_ID, 99, "B1")

    def test_correspondences_carry_mapped_page(self) -> None:
        page = self.svc.page_lookup(seed.BOOK_ID, 3, "B1")
        self.assertTrue(page["frame_correspondences"])
        for m in page["frame_correspondences"]:
            self.assertEqual(m["page"], 3)
        miss = {m["frame_label"]: m for m in page["missing_frame_reservations"]}
        # 缺段 R1-S2 中帧3 几何对应第3页，帧位与旧抄找号保留
        self.assertIn("R1:F03", miss)
        self.assertEqual(miss["R1:F03"]["legacy_code"], "CZ-46875/R1/F03")


class CliRenderTests(unittest.TestCase):
    def test_human_commands_render_without_keyerror(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        db = str(Path(tmp.name) / "cli.db")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc1 = film_cli.main(["--db", db, "page", "--page", "3", "--batch", "B1"])
            rc2 = film_cli.main(["--db", db, "frame", "--reel", "R1", "--frame", "5"])
            rc3 = film_cli.main(["--db", db, "missing", "--batch", "B1"])
            rc4 = film_cli.main(["--db", db, "batches"])
            rc5 = film_cli.main(["--db", db, "conflicts"])
        self.assertEqual((rc1, rc2, rc3, rc4, rc5), (0, 0, 0, 0, 0))
        out = buf.getvalue()
        self.assertIn("R1:F09", out)
        self.assertIn("CZ-46875/R1/F05", out)
        self.assertIn("缺帧保留位", out)
        tmp.cleanup()


class CorrectionFlowTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "test.db"
        self.svc = FilmService(db_path=str(self.db))

    def tearDown(self) -> None:
        self.svc.close()
        self.tmp.cleanup()

    def _c1(self, submitter=seed.SUBMITTER_A, base="B1"):
        return self.svc.create_correction(
            submitter=submitter,
            title=seed.CORRECTION_C1_TITLE,
            ops=[
                {"type": "mark_frame_missing", "reel_id": "R1", "frame": 9,
                 "reason": "复核判缺"},
                {"type": "set_preference", "book_id": seed.BOOK_ID, "page": 3,
                 "order": [seed.COPY_R2F1, seed.COPY_R1F9]},
            ],
            base_batch_id=base,
        )

    def test_preview_does_not_change_head(self) -> None:
        corr = self._c1()
        self.assertEqual(corr["status"], "previewed")
        self.assertEqual(corr["preview"]["affected_page_keys"], ["CE-46875:3"])
        self.assertEqual(self.svc.health()["head_batch"], "B1")
        head_page = self.svc.page_lookup(seed.BOOK_ID, 3, "head")
        self.assertEqual(head_page["preferred"]["copy_id"], seed.COPY_R1F9)

    def test_confirm_publishes_b2_and_b1_remains_original(self) -> None:
        corr = self._c1()
        result = self.svc.confirm_correction(corr["correction_id"])
        self.assertEqual(result["batch"]["batch_id"], "B2")

        head = self.svc.page_lookup(seed.BOOK_ID, 3, "head")
        self.assertEqual(head["preferred"]["copy_id"], seed.COPY_R2F1)
        r1 = next(c for c in head["copies"] if c["copy_id"] == seed.COPY_R1F9)
        self.assertEqual(r1["frame_status"], "missing")
        self.assertEqual(r1["rank"], 2)  # 记录保留，只是降为第二

        old = self.svc.page_lookup(seed.BOOK_ID, 3, "B1")
        self.assertEqual(old["preferred"]["copy_id"], seed.COPY_R1F9)
        f9_old = self.svc.frame_lookup("R1", 9, "B1")
        self.assertEqual(f9_old["frame_status"], "present")
        f9_new = self.svc.frame_lookup("R1", 9, "B2")
        self.assertEqual(f9_new["frame_status"], "missing")

        # 幂等重复确认
        again = self.svc.confirm_correction(corr["correction_id"])
        self.assertTrue(again["idempotent"])
        self.assertEqual(again["batch"]["batch_id"], "B2")
        self.assertEqual(len(self.svc.list_batches()), 2)

    def test_invalid_preference_order_rejected(self) -> None:
        with self.assertRaises(DomainError):
            self.svc.create_correction(
                submitter="x", title="bad",
                ops=[{"type": "set_preference", "book_id": seed.BOOK_ID, "page": 3,
                       "order": [seed.COPY_R2F1]}],  # 漏掉 R1 副本 = 想抹掉一份
                base_batch_id="B1",
            )

    def test_conflicting_late_confirmation_reports_changed_page_and_preserves_conflict(self) -> None:
        c1 = self._c1(seed.SUBMITTER_A)
        self.svc.confirm_correction(c1["correction_id"])

        c2 = self.svc.create_correction(
            submitter=seed.SUBMITTER_B, title=seed.CORRECTION_C2_TITLE,
            ops=[
                {"type": "mark_frame_missing", "reel_id": "R2", "frame": 1,
                 "reason": "相反线索"},
                {"type": "set_preference", "book_id": seed.BOOK_ID, "page": 3,
                 "order": [seed.COPY_R1F9, seed.COPY_R2F1]},
            ],
            base_batch_id="B1",
        )
        with self.assertRaises(ConflictError) as ctx:
            self.svc.confirm_correction(c2["correction_id"])
        report = ctx.exception.report
        self.assertEqual(report["current_head"], "B2")
        self.assertEqual(report["overlap_pages"], ["CE-46875:3"])
        changed = report["already_changed"][0]
        self.assertEqual(changed["batch_id"], "B2")
        self.assertEqual(changed["submitter"], seed.SUBMITTER_A)
        lines = " ".join(changed["pages"][0]["lines"])
        self.assertIn("R1:F09", lines)
        self.assertIn("R2:F01", lines)

        fresh = self.svc.get_correction(c2["correction_id"])
        self.assertEqual(fresh["status"], "conflicted")
        conflicts = self.svc.list_conflicts()
        self.assertEqual(len(conflicts), 1)
        self.assertEqual(conflicts[0]["status"], "unresolved")
        # 冲突没有污染头批次
        self.assertEqual(self.svc.health()["head_batch"], "B2")

    def test_non_overlapping_stale_base_can_apply(self) -> None:
        """旧基准之后的改动若不涉及同一页，允许在头批次上继续发布。"""
        c1 = self._c1()
        self.svc.confirm_correction(c1["correction_id"])
        # 基于 B1 给第 4 页补一条副本（R2:F02 几何上对应第4页），与第3页不重叠
        c3 = self.svc.create_correction(
            submitter="归档员·丙", title="补录第4页副本",
            ops=[{"type": "add_copy", "copy": {
                "book_id": seed.BOOK_ID, "page": 4, "reel_id": "R2", "frame": 2,
                "legacy_code": "CZ-46875/R2/F02-EXTRA", "source_note": "另一处卷首重拍"}}],
            base_batch_id="B1",
        )
        result = self.svc.confirm_correction(c3["correction_id"])
        self.assertEqual(result["batch"]["batch_id"], "B3")
        self.assertEqual(result["batch"]["parent_id"], "B2")


class RestartPersistenceTests(unittest.TestCase):
    def test_state_survives_process_restart(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        db = Path(tmp.name) / "restart.db"
        svc = FilmService(db_path=str(db))
        c1 = svc.create_correction(
            submitter=seed.SUBMITTER_A, title=seed.CORRECTION_C1_TITLE,
            ops=[
                {"type": "mark_frame_missing", "reel_id": "R1", "frame": 9, "reason": "判缺"},
                {"type": "set_preference", "book_id": seed.BOOK_ID, "page": 3,
                 "order": [seed.COPY_R2F1, seed.COPY_R1F9]},
            ], base_batch_id="B1",
        )
        svc.confirm_correction(c1["correction_id"])
        c2 = svc.create_correction(
            submitter=seed.SUBMITTER_B, title=seed.CORRECTION_C2_TITLE,
            ops=[
                {"type": "mark_frame_missing", "reel_id": "R2", "frame": 1, "reason": "相反线索"},
                {"type": "set_preference", "book_id": seed.BOOK_ID, "page": 3,
                 "order": [seed.COPY_R1F9, seed.COPY_R2F1]},
            ], base_batch_id="B1",
        )
        try:
            svc.confirm_correction(c2["correction_id"])
        except ConflictError:
            pass
        svc.close()

        # 模拟重启：全新 Store/Service 打开同一文件
        svc2 = FilmService(db_path=str(db))
        try:
            ids = [b["batch_id"] for b in svc2.list_batches()]
            self.assertEqual(ids, ["B1", "B2"])
            b1 = svc2.page_lookup(seed.BOOK_ID, 3, "B1")
            b2 = svc2.page_lookup(seed.BOOK_ID, 3, "B2")
            self.assertEqual(b1["preferred"]["copy_id"], seed.COPY_R1F9)
            self.assertEqual(b2["preferred"]["copy_id"], seed.COPY_R2F1)
            missing_b1 = {r["frame_label"] for r in svc2.missing_list("B1")["records"]}
            self.assertIn("R1:F05", missing_b1)
            self.assertEqual(len(svc2.list_conflicts()), 1)
        finally:
            svc2.close()
        tmp.cleanup()


class ConcurrencyTests(unittest.TestCase):
    def test_two_simultaneous_confirmations_one_wins_one_conflicts(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        db = Path(tmp.name) / "race.db"
        svc = FilmService(db_path=str(db))
        c1 = svc.create_correction(
            submitter="甲", title="更正一",
            ops=[{"type": "set_preference", "book_id": seed.BOOK_ID, "page": 3,
                  "order": [seed.COPY_R2F1, seed.COPY_R1F9]}],
            base_batch_id="B1",
        )
        c2 = svc.create_correction(
            submitter="乙", title="更正二（冲突）",
            ops=[
                {"type": "mark_frame_missing", "reel_id": "R2", "frame": 1, "reason": "相反线索"},
                {"type": "set_preference", "book_id": seed.BOOK_ID, "page": 3,
                 "order": [seed.COPY_R1F9, seed.COPY_R2F1]},
            ],
            base_batch_id="B1",
        )
        outcomes: list[str] = []
        errors: list[Exception] = []

        def confirm(cid: str) -> None:
            try:
                svc.confirm_correction(cid)
                outcomes.append("ok")
            except ConflictError:
                outcomes.append("conflict")
            except Exception as exc:  # noqa: BLE001
                errors.append(exc)

        t1 = threading.Thread(target=confirm, args=(c1["correction_id"],))
        t2 = threading.Thread(target=confirm, args=(c2["correction_id"],))
        t1.start(); t2.start(); t1.join(); t2.join()
        svc.close()

        self.assertFalse(errors, f"出现非预期异常：{errors}")
        self.assertEqual(sorted(outcomes), ["conflict", "ok"])
        # 只有一个新批次；用全新连接验证已提交数据落盘
        store = Store(str(db))
        try:
            self.assertEqual([b["batch_id"] for b in store.list_batches()], ["B1", "B2"])
        finally:
            store.close()
            tmp.cleanup()


if __name__ == "__main__":
    unittest.main(verbosity=2)
