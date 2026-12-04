"""工作流单元测试：隐私隔离、冲突归组、并发提交唯一性、版本对齐、合并落盘与重启。

运行：
    python3 -m unittest discover -s tests -v
"""

from __future__ import annotations

import sys
import tempfile
import threading
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

from journal_review import api, domain  # noqa: E402
from journal_review.seed import (  # noqa: E402
    ARTICLE_ID,
    PRIVACY_ARTICLE,
    PRIVACY_V1,
    seed_canonical,
    seed_privacy_case,
)
from journal_review.storage import Store  # noqa: E402


class DomainConflictTests(unittest.TestCase):
    def test_delete_paragraph_vs_one_word_edit_is_overlap(self):
        text = "运动会在周五下午准时开始。"
        delete_all = {"annotation_id": "a", "pid": "p2", "kind": "delete_paragraph"}
        edit_word = {"annotation_id": "b", "pid": "p2", "kind": "replace_text",
                     "start": 8, "end": 10, "anchor": "准时", "proposed": "如期"}
        self.assertEqual(
            domain.conflict_between(delete_all, edit_word, text),
            "delete_paragraph_vs_edit",
        )

    def test_identical_suggestions_are_not_conflict(self):
        text = "九月的风掠过操场。"
        a = {"annotation_id": "a", "pid": "p1", "kind": "replace_text",
             "start": 3, "end": 5, "anchor": "掠过", "proposed": "吹过"}
        b = dict(a, annotation_id="b")
        self.assertIsNone(domain.conflict_between(a, b, text))

    def test_same_span_different_replacement_conflicts(self):
        text = "李明像一阵风冲过终点。"
        a = {"annotation_id": "a", "pid": "p3", "kind": "replace_text",
             "start": 2, "end": 6, "anchor": "像一阵风", "proposed": "如离弦之箭"}
        b = {"annotation_id": "b", "pid": "p3", "kind": "replace_text",
             "start": 2, "end": 6, "anchor": "像一阵风", "proposed": "似闪电"}
        self.assertEqual(domain.conflict_between(a, b, text), "contradictory_edits")

    def test_apply_edits_descending_offsets(self):
        text = "班长给运动员递水，嗓子都喊哑了。"
        ins_point = text.index("递水") + len("递水")
        rs = text.index("嗓子都喊哑了")
        re_ = rs + len("嗓子都喊哑了")
        insert = {"op": "insert_text", "pid": "p4", "start": ins_point, "end": ins_point,
                  "find": "递水", "replacement": "和毛巾"}
        replace = {"op": "replace_text", "pid": "p4", "start": rs, "end": re_,
                   "find": "嗓子都喊哑了", "replacement": "嗓子都喊得沙哑"}
        out = domain.apply_edits_to_text(text, [replace, insert])
        self.assertEqual(out, "班长给运动员递水和毛巾，嗓子都喊得沙哑。")


class PrivacyAndDistributionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "privacy.db"
        seed_privacy_case(self.db, force=True)
        self.store = Store(str(self.db))

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_draft_annotations_invisible_and_anchored_to_original(self):
        self.assertEqual(self.store.comparison_annotations(PRIVACY_V1), [])
        dist = api.distribute(self.store, PRIVACY_ARTICLE)
        self.assertEqual(dist["fragment_count"], 0)
        pa = self.store.get_annotation("ann-pa1")
        self.assertEqual(pa["version_id"], PRIVACY_V1)
        self.assertEqual(
            [a for a in self.store.list_annotations() if a["version_id"] == "art-privacy-v2"],
            [],
        )
        # 交回后才可见、才分发
        self.store.submit_review("rev-pa")
        self.store.submit_review("rev-pb")
        dist = api.distribute(self.store, PRIVACY_ARTICLE)
        self.assertEqual(dist["fragment_count"], 1)
        f = dist["fragments"][0]
        self.assertEqual(f["reason_code"], "delete_paragraph_vs_edit")
        self.assertEqual(set(f["annotation_ids"]), {"ann-pa1", "ann-pb1"})


class SampleWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "sample.db"
        seed_canonical(self.db, force=True)
        self.store = Store(str(self.db))
        dist = api.distribute(self.store, ARTICLE_ID)
        self.frags = {f["pid"]: f for f in dist["fragments"]}

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_seed_has_three_conflicts_and_raw_opinions(self):
        self.assertEqual(set(self.frags), {"p2", "p3", "p5"})
        f2 = self.frags["p2"]
        self.assertEqual(f2["reason_code"], "delete_paragraph_vs_edit")
        self.assertEqual({m["annotation_id"] for m in f2["annotations"]},
                         {"ann-a2", "ann-b2"})
        # 一致建议 p1 不产生片段
        self.assertNotIn("p1", self.frags)

    def test_threaded_decision_race_single_winner_and_idempotent(self):
        fid = self.frags["p5"]["fragment_id"]
        barrier = threading.Barrier(4)
        outcomes: list[dict] = []
        lock = threading.Lock()

        def worker(i: int, sid: str, choice: str, custom: str | None):
            store = Store(str(self.db))  # 每线程独立连接，模拟两个/多人同时处理
            try:
                barrier.wait()
                kwargs = dict(fragment_id=fid, actor=f"thread-arbiter-{i}",
                              submission_id=sid, choice=choice)
                if custom:
                    kwargs["custom_text"] = custom
                res = api.submit_decision(store, **kwargs)
                with lock:
                    outcomes.append(res)
            finally:
                store.close()

        threads = [
            threading.Thread(target=worker, args=(1, "th-race-1", "a", None)),
            threading.Thread(target=worker, args=(2, "th-race-2", "b", None)),
            threading.Thread(target=worker, args=(3, "th-race-3", "custom", "余晖")),
            threading.Thread(target=worker, args=(4, "th-race-4", "a", None)),
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)

        accepted = [r for r in outcomes if r["outcome"] == "accepted"]
        self.assertEqual(len(accepted), 1, [r["outcome"] for r in outcomes])
        winner_did = accepted[0]["decision"]["decision_id"]
        self.assertTrue(all(r["decision"]["decision_id"] == winner_did for r in outcomes))
        self.assertEqual(len(self.store.list_decisions(fid)), 1)

        # 同一提交编号重放
        win = accepted[0]["decision"]
        replay_store = Store(str(self.db))
        try:
            replay = api.submit_decision(
                replay_store, fragment_id=fid, actor=win["actor"],
                submission_id=win["submission_id"], choice=win["choice"],
                custom_text=(win["payload"].get("custom_text") if win["choice"] == "custom" else None),
            )
            self.assertTrue(replay["idempotent_replay"])
            self.assertEqual(replay["decision"]["decision_id"], winner_did)
        finally:
            replay_store.close()
        self.assertEqual(len(self.store.list_decisions(fid)), 1)

    def test_claim_race_only_one_claim(self):
        fid = self.frags["p3"]["fragment_id"]
        barrier = threading.Barrier(3)
        results = []
        lock = threading.Lock()

        def worker(i: int):
            store = Store(str(self.db))
            try:
                barrier.wait()
                r = api.claim(store, fid, f"claim-thread-{i}")
                with lock:
                    results.append(r)
            finally:
                store.close()

        ts = [threading.Thread(target=worker, args=(i,)) for i in range(1, 4)]
        for t in ts:
            t.start()
        for t in ts:
            t.join(timeout=30)
        self.assertEqual(sum(1 for r in results if r["accepted"]), 1)
        self.assertEqual({r["fragment"]["claimed_by"] for r in results},
                         {next(r["actor"] for r in results if r["accepted"])})

    def test_plan_buckets_provenance_and_apply(self):
        # 确定性裁决 p2（采纳乙）与 p3（自定义）；p5 保持 pending 也应在计划中列出
        api.submit_decision(
            self.store, fragment_id=self.frags["p2"]["fragment_id"],
            actor="arbiter-chen", submission_id="dec-test-p2", choice="b",
            rationale="测试裁决",
        )
        api.submit_decision(
            self.store, fragment_id=self.frags["p3"]["fragment_id"],
            actor="arbiter-chen", submission_id="dec-test-p3", choice="custom",
            custom_text="快得像离弦之箭",
        )
        plan = api.build_plan(self.store, ARTICLE_ID)
        c = plan["counts"]
        # p1 both + p4 两条 + p2 裁决 = 4 可应用；
        # p3 文本冲突、p6 移位 = 2 单列；p5 未裁决 = 1 pending
        self.assertEqual(c["applicable"], 4, c)
        self.assertEqual(c["applicable_from_both_reviews"], 1)
        self.assertEqual(c["applicable_from_single_review"], 2)
        self.assertEqual(c["applicable_from_arbiter"], 1)
        self.assertEqual(c["manual_moved"], 1)
        self.assertEqual(c["manual_text_conflict"], 1)  # 仅 p3（p5 还没裁决）
        self.assertEqual(c["pending"], 1)  # p5 未裁决
        self.assertEqual(c["notes"], 1)

        p1 = next(i for i in plan["applicable"] if i["pid"] == "p1")
        self.assertEqual(p1["provenance"], "both")
        p2 = next(i for i in plan["applicable"] if i["pid"] == "p2")
        self.assertEqual(p2["decision_origin"], "arbiter")
        self.assertEqual(p2["choice"], "b")

        result = api.apply_plan(self.store, ARTICLE_ID, actor="test-editor")
        self.assertEqual(result["new_version_id"], "art-autumn-v3")
        self.assertEqual(len(result["applied"]), 4)
        # 2 处单列（p3 文本冲突、p6 移位）+ 1 处未裁决（p5）
        self.assertEqual(len(result["skipped"]), 3)

        v3 = {p["pid"]: p["text"] for p in self.store.get_paragraphs("art-autumn-v3")}
        self.assertEqual(v3["p1"], "九月的风吹过操场，带着桂花的香气。")
        self.assertEqual(v3["p2"], "运动会在周五下午如期开始。各班同学排着整齐的队伍，口号声响彻校园。")
        self.assertEqual(v3["p4"], "看台上的欢呼声一浪高过一浪。班长小林忙着给运动员递水和毛巾，嗓子都喊得沙哑。")
        self.assertIn("像风一样冲了出去", v3["p3"])
        self.assertTrue(v3["p5"].startswith("落日"))
        # 调序保留
        ords = {p["pid"]: p["ord"] for p in self.store.get_paragraphs("art-autumn-v3")}
        self.assertEqual(ords["p7"], 5)
        self.assertEqual(ords["p6"], 6)

    def test_state_survives_reopen(self):
        api.submit_decision(
            self.store, fragment_id=self.frags["p2"]["fragment_id"],
            actor="arbiter-chen", submission_id="dec-restart-1", choice="b",
        )
        self.store.close()
        reopened = Store(str(self.db))  # 模拟进程重启后重新打开
        try:
            frag = reopened.get_fragment(self.frags["p2"]["fragment_id"])
            self.assertEqual(frag["status"], "decided")
            self.assertEqual(frag["decision"]["submission_id"], "dec-restart-1")
            plan = api.build_plan(reopened, ARTICLE_ID)
            self.assertEqual(plan["counts"]["applicable_from_arbiter"], 1)
        finally:
            reopened.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
