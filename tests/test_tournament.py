import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from tournament.store import Store, TournamentError  # noqa: E402


def new_store():
    tmp = tempfile.NamedTemporaryFile(suffix=".sqlite3", delete=False)
    tmp.close()
    os.unlink(tmp.name)
    return Store(tmp.name), tmp.name


class ByeTests(unittest.TestCase):
    def test_preset_empty_slot_gives_single_bye_and_origin(self):
        store, _ = new_store()
        bracket = store.create_tournament("示例", ["甲", "乙", "丙", None])
        sf2 = next(m for m in bracket["matches"] if m["match"] == "sf2")
        self.assertEqual(sf2["status"], "recorded")
        self.assertEqual(sf2["result"]["kind"], "bye")
        self.assertEqual(sf2["winner"], "丙")

        final = next(m for m in bracket["matches"] if m["match"] == "final")
        # final 的 a 侧来自 sf1 胜者, b 侧来自 sf2 胜者(即空位晋级的丙)
        b_side = final["slots"]["b"]
        self.assertEqual(b_side["team"], "丙")
        self.assertEqual(b_side["origin"]["type"], "bye")
        self.assertEqual(b_side["origin"]["rule"], "single_team_advance")
        self.assertEqual(b_side["origin"]["bye_match"], "sf2")

        byes = store.list_byes(bracket["tournament_id"])
        self.assertEqual(len(byes), 1)
        self.assertEqual(byes[0]["match"], "sf2")

        # 规则只生效一次: 反复解析不会新增记录
        store.get_bracket(bracket["tournament_id"])
        self.assertEqual(len(store.list_byes(bracket["tournament_id"])), 1)


class StatusTests(unittest.TestCase):
    def test_playable_waiting_recorded(self):
        store, _ = new_store()
        tid = store.create_tournament("示例", ["甲", "乙", "丙", "丁"])["tournament_id"]

        sf1 = store.get_match(tid, "sf1")
        self.assertEqual(sf1["status"], "playable")
        final = store.get_match(tid, "final")
        self.assertEqual(final["status"], "waiting")
        self.assertEqual(final["status_detail"]["reason"], "previous_round_pending")

        store.report_result(tid, "sf1", 21, 10)
        self.assertEqual(store.get_match(tid, "sf1")["status"], "recorded")
        # 另一方未定时仍等待
        self.assertEqual(store.get_match(tid, "final")["status"], "waiting")

    def test_duplicate_report_single_record(self):
        store, _ = new_store()
        tid = store.create_tournament("示例", ["甲", "乙", "丙", "丁"])["tournament_id"]
        first = store.report_result(tid, "sf1", 21, 10)
        second = store.report_result(tid, "sf1", 21, 10)
        self.assertTrue(second["duplicate"])
        self.assertEqual(first["result"]["result_id"], second["result"]["result_id"])
        active = [r for r in store.list_results(tid) if r["status"] == "active"]
        self.assertEqual(len([r for r in active if r["match"] == "sf1"]), 1)

        with self.assertRaises(TournamentError) as ctx:
            store.report_result(tid, "sf1", 10, 21)
        self.assertEqual(ctx.exception.code, "result_already_recorded")


class CorrectionTests(unittest.TestCase):
    def scenario(self):
        store, path = new_store()
        tid = store.create_tournament("示例", ["甲", "乙", "丙", "丁"])["tournament_id"]
        store.report_result(tid, "sf1", 21, 10)   # 甲胜乙
        store.report_result(tid, "sf2", 21, 10)   # 丙胜丁
        return store, path, tid

    def test_preview_flags_downstream_not_locked(self):
        store, _, tid = self.scenario()
        plan = store.plan_correction(tid, "sf1", 10, 21)  # 改成乙胜
        self.assertFalse(plan["blocked"])
        changed = {d["match"]: d for d in plan["downstream"]}
        self.assertIn("final", changed)
        self.assertEqual(changed["final"]["new_teams"], ["乙", "丙"])
        self.assertFalse(changed["final"]["has_result"])

    def test_correct_before_final_is_played(self):
        store, path, tid = self.scenario()
        version = store.get_bracket(tid)["bracket_version"]
        out = store.correct_result(
            tid, "sf1", 10, 21, expected_version=version
        )
        # 队名不变(甲/乙都真实上场), 只有比分被改正, 胜者变成乙
        self.assertEqual(out["result"]["teams"], ["甲", "乙"])
        self.assertEqual((out["result"]["score_a"], out["result"]["score_b"]), (10, 21))
        final_slots = store.get_match(tid, "final")["slots"]
        self.assertEqual(final_slots["a"]["team"], "乙")
        # final 的 b 侧是丙, 名次场是甲对丁
        self.assertEqual(store.get_match(tid, "placement")["teams"], ["甲", "丁"])

        # 重启后签表和更正记录都在
        reopened = Store(path)
        self.assertEqual(reopened.get_match(tid, "final")["slots"]["a"]["team"], "乙")
        corrections = reopened.list_corrections(tid)
        self.assertEqual(len(corrections), 1)
        self.assertEqual(corrections[0]["old_teams"], ["甲", "乙"])
        self.assertEqual(corrections[0]["new_teams"], ["甲", "乙"])
        self.assertEqual(
            (corrections[0]["old_score"]["a"], corrections[0]["old_score"]["b"]),
            (21, 10),
        )
        self.assertEqual(
            (corrections[0]["new_score"]["a"], corrections[0]["new_score"]["b"]),
            (10, 21),
        )

    def test_correction_blocked_when_final_reported(self):
        store, path, tid = self.scenario()
        store.report_result(tid, "final", 21, 15)  # 甲对丙已上报
        with self.assertRaises(TournamentError) as ctx:
            store.correct_result(tid, "sf1", 10, 21,
                                 expected_version=store.get_bracket(tid)["bracket_version"])
        self.assertEqual(ctx.exception.code, "downstream_results_locked")
        self.assertIn("final", [x["match"] for x in ctx.exception.details["locked_results"]])

        store.retract_result(tid, "final")
        out = store.correct_result(tid, "sf1", 10, 21,
                                   expected_version=store.get_bracket(tid)["bracket_version"])
        self.assertEqual(store.get_match(tid, "final")["teams"], ["乙", "丙"])
        self.assertEqual(out["result"]["teams"], ["甲", "乙"])

    def test_results_stay_with_actual_teams(self):
        store, _, tid = self.scenario()
        store.report_result(tid, "placement", 5, 9)
        # 撤回名次场后才能改签表
        store.retract_result(tid, "placement")
        out = store.correct_result(
            tid, "sf1", 10, 21,
            expected_version=store.get_bracket(tid)["bracket_version"],
        )
        self.assertEqual(out["result"]["teams"], ["甲", "乙"])
        # 历史成绩仍贴在原队伍上: 旧记录是甲/乙 21:10, 新记录是甲/乙 10:21
        results = store.list_results(tid)
        sf1 = [r for r in results if r["match"] == "sf1" and r["status"] == "active"][0]
        self.assertEqual(sf1["teams"], ["甲", "乙"])
        old = [r for r in results if r["match"] == "sf1" and r["status"] == "superseded"][0]
        self.assertEqual(old["teams"], ["甲", "乙"])
        self.assertEqual((old["score_a"], old["score_b"]), (21, 10))
        self.assertEqual(store.get_match(tid, "final")["teams"], ["乙", "丙"])

    def test_retract_blocked_when_downstream_reported(self):
        store, _, tid = self.scenario()
        store.report_result(tid, "final", 21, 15)  # 甲对丙
        with self.assertRaises(TournamentError) as ctx:
            store.retract_result(tid, "sf1")
        self.assertEqual(ctx.exception.code, "downstream_results_locked")
        self.assertIn("final", [x["match"] for x in ctx.exception.details["locked_results"]])

        store.retract_result(tid, "final")
        store.retract_result(tid, "sf1")
        self.assertEqual(store.get_match(tid, "final")["status"], "waiting")

    def test_bye_cannot_be_retracted(self):
        store, _ = new_store()
        tid = store.create_tournament("示例", ["甲", "乙", "丙", None])["tournament_id"]
        with self.assertRaises(TournamentError) as ctx:
            store.retract_result(tid, "sf2")
        self.assertEqual(ctx.exception.code, "match_is_bye")
        # 记录仍在且仍生效
        self.assertEqual(len(store.list_byes(tid)), 1)


class ConcurrencyTests(unittest.TestCase):
    def test_stale_version_conflicts(self):
        store, _, tid = CorrectionTests().scenario()
        version = store.get_bracket(tid)["bracket_version"]

        barrier = threading.Barrier(2)
        outcomes = []

        def worker(new_score):
            barrier.wait()
            try:
                store.correct_result(
                    tid, "sf1", new_score, 30 - new_score,
                    expected_version=version,
                )
                outcomes.append("ok")
            except TournamentError as exc:
                outcomes.append(exc.code)

        threads = [threading.Thread(target=worker, args=(5,)),
                   threading.Thread(target=worker, args=(7,))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertIn("ok", outcomes)
        self.assertIn("bracket_version_conflict", outcomes)
        # 只有一份生效结果
        active = [r for r in store.list_results(tid)
                  if r["match"] == "sf1" and r["status"] == "active"]
        self.assertEqual(len(active), 1)


class HttpTests(unittest.TestCase):
    def test_end_to_end(self):
        from http.server import ThreadingHTTPServer
        from tournament.http_api import make_handler

        store, path = new_store()
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(store))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_address[1]}"

        def call(method, path, body=None):
            data = None if body is None else json.dumps(body).encode()
            req = urllib.request.Request(base + path, data=data, method=method,
                                         headers={"Content-Type": "application/json"})
            try:
                with urllib.request.urlopen(req) as resp:
                    return resp.status, json.loads(resp.read())
            except urllib.error.HTTPError as exc:
                return exc.code, json.loads(exc.read())

        try:
            status, created = call("POST", "/api/tournaments",
                                   {"name": "示例", "teams": ["甲", "乙", "丙", "丁"]})
            self.assertEqual(status, 201)
            tid = created["tournament_id"]
            status, _ = call("POST", f"/api/tournaments/{tid}/matches/sf1/result",
                             {"score_a": 21, "score_b": 10})
            self.assertEqual(status, 201)
            status, dup = call("POST", f"/api/tournaments/{tid}/matches/sf1/result",
                               {"score_a": 21, "score_b": 10})
            self.assertTrue(dup["duplicate"])
            call("POST", f"/api/tournaments/{tid}/matches/sf2/result",
                 {"score_a": 21, "score_b": 10})
            status, plan = call("POST", f"/api/tournaments/{tid}/matches/sf1/correction/preview",
                                {"score_a": 10, "score_b": 21})
            self.assertEqual(status, 200)
            status, corr = call("POST", f"/api/tournaments/{tid}/matches/sf1/correction",
                                {"score_a": 10, "score_b": 21,
                                 "bracket_version": plan["bracket_version"]})
            self.assertEqual(status, 200)
            status, bracket = call("GET", f"/api/tournaments/{tid}")
            final = next(m for m in bracket["matches"] if m["match"] == "final")
            self.assertEqual(final["teams"], ["乙", "丙"])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
