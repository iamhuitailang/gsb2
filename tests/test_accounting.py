"""Accounting tests for :mod:`app.store`.

Run with ``python -m unittest discover -s tests -v``.
"""

from __future__ import annotations

import os
import sqlite3
import tempfile
import threading
import unittest

from app.store import ApiError, Store


class StoreTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self._tmpdir.name, "test.db")
        self.store = Store(self.db_path)

    def tearDown(self) -> None:
        self._tmpdir.cleanup()

    # -- helpers ------------------------------------------------------------

    def make_group(self, opening: int = 120, name: str = "group-a") -> int:
        return self.store.create_group(name, opening)["id"]

    def make_experiment(self, group_id: int, minutes: int, name: str = "exp") -> int:
        return self.store.create_experiment(group_id, name, minutes)["experiment"]["id"]

    def assert_balanced(self, group_id: int) -> dict:
        report = self.store.reconcile(group_id)
        self.assertTrue(report["balanced"], report)
        self.assertEqual(report["difference_minutes"], 0)
        self.assertEqual(
            report["opening_minutes"],
            report["balance_minutes"]
            + report["reserved_minutes"]
            + report["consumed_minutes"],
        )
        return report

    def assert_error(self, code: str, fn, *args, **kwargs) -> ApiError:
        with self.assertRaises(ApiError) as ctx:
            fn(*args, **kwargs)
        self.assertEqual(ctx.exception.code, code, ctx.exception.to_dict())
        return ctx.exception


class GroupAndReservationTests(StoreTestCase):
    def test_new_group_balance_equals_opening(self) -> None:
        group_id = self.make_group(120)
        group = self.store.get_group(group_id)
        self.assertEqual(group["opening_minutes"], 120)
        self.assertEqual(group["balance_minutes"], 120)
        self.assertEqual(group["reserved_minutes"], 0)
        self.assertEqual(group["consumed_minutes"], 0)
        self.assert_balanced(group_id)

    def test_two_concurrent_reservations_hold_minutes(self) -> None:
        group_id = self.make_group(120)
        self.make_experiment(group_id, 50, "A")
        self.make_experiment(group_id, 40, "B")
        group = self.store.get_group(group_id)
        self.assertEqual(group["balance_minutes"], 30)
        self.assertEqual(group["reserved_minutes"], 90)
        self.assertEqual(group["consumed_minutes"], 0)
        self.assert_balanced(group_id)

    def test_cannot_reserve_more_than_balance(self) -> None:
        group_id = self.make_group(120)
        self.make_experiment(group_id, 100, "A")
        err = self.assert_error(
            "insufficient_balance", self.store.create_experiment, group_id, "B", 30
        )
        self.assertEqual(err.details["available_minutes"], 20)
        group = self.store.get_group(group_id)
        self.assertEqual(group["balance_minutes"], 20)
        self.assertEqual(len(group["experiments"]), 1)
        self.assert_balanced(group_id)

    def test_rejects_non_integer_minutes(self) -> None:
        group_id = self.make_group(120)
        self.assert_error(
            "invalid_argument", self.store.create_experiment, group_id, "A", "10"
        )
        self.assert_error(
            "invalid_argument", self.store.create_experiment, group_id, "A", 10.5
        )
        self.assert_error(
            "invalid_argument", self.store.create_experiment, group_id, "A", True
        )
        self.assert_error(
            "invalid_argument", self.store.create_experiment, group_id, "A", -1
        )


class ResizeTests(StoreTestCase):
    def test_resize_up_charges_balance(self) -> None:
        group_id = self.make_group(120)
        exp_id = self.make_experiment(group_id, 40, "A")
        result = self.store.resize_experiment(exp_id, 70)
        self.assertEqual(result["experiment"]["estimated_minutes"], 70)
        self.assertEqual(result["experiment"]["reserved_minutes"], 70)
        group = self.store.get_group(group_id)
        self.assertEqual(group["balance_minutes"], 50)
        self.assert_balanced(group_id)

    def test_resize_down_returns_minutes(self) -> None:
        group_id = self.make_group(120)
        exp_id = self.make_experiment(group_id, 60, "A")
        self.store.resize_experiment(exp_id, 25)
        group = self.store.get_group(group_id)
        self.assertEqual(group["balance_minutes"], 95)
        self.assert_balanced(group_id)

    def test_failed_resize_leaves_reservation_and_balance_untouched(self) -> None:
        group_id = self.make_group(120)
        exp_id = self.make_experiment(group_id, 100, "A")
        before = self.store.get_group(group_id)
        self.assert_error("insufficient_balance", self.store.resize_experiment, exp_id, 130)
        after = self.store.get_group(group_id)
        self.assertEqual(before["balance_minutes"], after["balance_minutes"])
        self.assertEqual(before["reserved_minutes"], after["reserved_minutes"])
        exp = self.store.get_experiment(exp_id)["experiment"]
        self.assertEqual(exp["estimated_minutes"], 100)
        self.assertEqual(exp["reserved_minutes"], 100)
        self.assert_balanced(group_id)

    def test_cannot_resize_started_experiment(self) -> None:
        group_id = self.make_group(120)
        exp_id = self.make_experiment(group_id, 40, "A")
        self.store.start_experiment(exp_id)
        self.assert_error("invalid_state", self.store.resize_experiment, exp_id, 50)
        self.assert_balanced(group_id)


class SettlementTests(StoreTestCase):
    def test_partial_settlement_returns_unused_once(self) -> None:
        group_id = self.make_group(120)
        exp_id = self.make_experiment(group_id, 60, "A")
        self.store.start_experiment(exp_id)
        result = self.store.settle_experiment(exp_id, 25)
        self.assertEqual(result["experiment"]["status"], "completed")
        self.assertEqual(result["experiment"]["actual_minutes"], 25)
        self.assertEqual(result["experiment"]["reserved_minutes"], 0)
        group = result["group"]
        self.assertEqual(group["balance_minutes"], 95)  # 120-60 reserved, +35 returned
        self.assertEqual(group["reserved_minutes"], 0)
        self.assertEqual(group["consumed_minutes"], 25)
        self.assert_balanced(group_id)

    def test_double_settlement_returns_nothing_extra(self) -> None:
        group_id = self.make_group(120)
        exp_id = self.make_experiment(group_id, 60, "A")
        self.store.settle_experiment(exp_id, 25)
        before = self.store.get_group(group_id)
        self.assert_error("already_settled", self.store.settle_experiment, exp_id, 25)
        after = self.store.get_group(group_id)
        self.assertEqual(before["balance_minutes"], after["balance_minutes"])
        self.assertEqual(before["consumed_minutes"], after["consumed_minutes"])
        self.assert_balanced(group_id)

    def test_settle_after_cancel_is_rejected(self) -> None:
        group_id = self.make_group(120)
        exp_id = self.make_experiment(group_id, 60, "A")
        self.store.cancel_experiment(exp_id)
        self.assert_error("already_cancelled", self.store.settle_experiment, exp_id, 10)
        group = self.store.get_group(group_id)
        self.assertEqual(group["balance_minutes"], 120)
        self.assertEqual(group["consumed_minutes"], 0)
        self.assert_balanced(group_id)

    def test_cancel_after_settle_is_rejected(self) -> None:
        group_id = self.make_group(120)
        exp_id = self.make_experiment(group_id, 60, "A")
        self.store.settle_experiment(exp_id, 10)
        self.assert_error("already_settled", self.store.cancel_experiment, exp_id)
        group = self.store.get_group(group_id)
        self.assertEqual(group["consumed_minutes"], 10)
        self.assert_balanced(group_id)

    def test_cancel_returns_full_reservation(self) -> None:
        group_id = self.make_group(120)
        exp_id = self.make_experiment(group_id, 45, "A")
        self.store.cancel_experiment(exp_id)
        group = self.store.get_group(group_id)
        self.assertEqual(group["balance_minutes"], 120)
        self.assertEqual(group["reserved_minutes"], 0)
        self.assert_balanced(group_id)

    def test_actual_cannot_exceed_reserved(self) -> None:
        group_id = self.make_group(120)
        exp_id = self.make_experiment(group_id, 30, "A")
        self.assert_error(
            "actual_exceeds_reserved", self.store.settle_experiment, exp_id, 31
        )
        exp = self.store.get_experiment(exp_id)["experiment"]
        self.assertEqual(exp["status"], "scheduled")
        self.assert_balanced(group_id)


class TransferTests(StoreTestCase):
    def test_transfer_moves_minutes_between_experiments(self) -> None:
        group_id = self.make_group(120)
        a = self.make_experiment(group_id, 50, "A")
        b = self.make_experiment(group_id, 20, "B")
        result = self.store.transfer_minutes(a, b, 15)
        self.assertEqual(result["from"]["estimated_minutes"], 35)
        self.assertEqual(result["to"]["estimated_minutes"], 35)
        group = self.store.get_group(group_id)
        self.assertEqual(group["balance_minutes"], 50)  # unchanged by transfer
        self.assertEqual(group["reserved_minutes"], 70)
        self.assert_balanced(group_id)

    def test_transfer_rejects_cross_group(self) -> None:
        g1 = self.make_group(120, "g1")
        g2 = self.make_group(120, "g2")
        a = self.make_experiment(g1, 50, "A")
        b = self.make_experiment(g2, 20, "B")
        self.assert_error("cross_group_transfer", self.store.transfer_minutes, a, b, 10)
        self.assert_balanced(g1)
        self.assert_balanced(g2)

    def test_transfer_rejects_started_target(self) -> None:
        group_id = self.make_group(120)
        a = self.make_experiment(group_id, 50, "A")
        b = self.make_experiment(group_id, 20, "B")
        self.store.start_experiment(b)
        self.assert_error("target_not_scheduled", self.store.transfer_minutes, a, b, 10)
        self.assert_balanced(group_id)

    def test_transfer_rejects_more_than_reserved(self) -> None:
        group_id = self.make_group(120)
        a = self.make_experiment(group_id, 50, "A")
        b = self.make_experiment(group_id, 20, "B")
        self.assert_error("insufficient_reservation", self.store.transfer_minutes, a, b, 51)
        self.assert_balanced(group_id)

    def test_transfer_is_recorded_on_both_legs(self) -> None:
        group_id = self.make_group(120)
        a = self.make_experiment(group_id, 50, "A")
        b = self.make_experiment(group_id, 20, "B")
        result = self.store.transfer_minutes(a, b, 15)
        correlation_id = result["correlation_id"]
        events = self.store.list_events(group_id)["events"]
        legs = [e for e in events if e["correlation_id"] == correlation_id]
        self.assertEqual({e["type"] for e in legs}, {"transfer_out", "transfer_in"})
        self.assertEqual({e["experiment_id"] for e in legs}, {a, b})
        self.assertTrue(all(e["minutes"] == 15 for e in legs))


class RestartAndConcurrencyTests(StoreTestCase):
    def test_state_and_events_survive_restart(self) -> None:
        group_id = self.make_group(120)
        a = self.make_experiment(group_id, 50, "A")
        b = self.make_experiment(group_id, 30, "B")
        correlation = self.store.transfer_minutes(a, b, 10)["correlation_id"]
        self.store.settle_experiment(a, 20)

        reopened = Store(self.db_path)
        group = reopened.get_group(group_id)
        # 120 opening: A reserved 50, B reserved 30; transfer 10 A->B keeps the
        # group total at 80 reserved; A settles 20 of its 40 held, returning 20.
        self.assertEqual(group["balance_minutes"], 60)  # 120 - 50 - 30 + 20 returned
        self.assertEqual(group["reserved_minutes"], 40)
        self.assertEqual(group["consumed_minutes"], 20)
        report = reopened.reconcile(group_id)
        self.assertTrue(report["balanced"])

        events = reopened.list_events(group_id)["events"]
        types = [e["type"] for e in events]
        self.assertIn("experiment_settled", types)
        transfer_legs = [e for e in events if e["correlation_id"] == correlation]
        self.assertEqual(len(transfer_legs), 2)

    def test_concurrent_reservations_do_not_oversubscribe(self) -> None:
        group_id = self.make_group(120, "race")
        # Build the per-thread stores up front so the race is on the business
        # write, not on schema initialisation.
        stores = [Store(self.db_path), Store(self.db_path)]
        barrier = threading.Barrier(2)
        results: list[str] = []
        lock = threading.Lock()

        def worker(store: Store, name: str) -> None:
            barrier.wait()
            try:
                store.create_experiment(group_id, name, 80)
                outcome = "ok"
            except ApiError as exc:
                outcome = exc.code
            with lock:
                results.append(outcome)

        threads = [
            threading.Thread(target=worker, args=(stores[0], "A")),
            threading.Thread(target=worker, args=(stores[1], "B")),
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(sorted(results), ["insufficient_balance", "ok"])
        report = self.store.reconcile(group_id)
        self.assertTrue(report["balanced"])
        self.assertEqual(report["reserved_minutes"], 80)
        self.assertEqual(report["balance_minutes"], 40)

    def test_balance_column_matches_derived_balance(self) -> None:
        group_id = self.make_group(120)
        a = self.make_experiment(group_id, 50, "A")
        self.store.transfer_minutes(a, self.make_experiment(group_id, 10, "B"), 5)
        self.store.settle_experiment(a, 30)
        conn = sqlite3.connect(self.db_path)
        try:
            balance = conn.execute(
                "SELECT balance_minutes FROM groups WHERE id = ?", (group_id,)
            ).fetchone()[0]
        finally:
            conn.close()
        self.assertEqual(balance, self.store.reconcile(group_id)["balance_minutes"])


class SampleScenarioTests(StoreTestCase):
    """Requirement 5: a 120-minute group exercise with the full end-to-end flow."""

    def test_end_to_end_sample(self) -> None:
        group_id = self.make_group(120, "lab-shared-pool")

        # 1. Two simultaneous reservations.
        a = self.make_experiment(group_id, 50, "experiment-A")
        b = self.make_experiment(group_id, 40, "experiment-B")
        group = self.store.get_group(group_id)
        self.assertEqual(group["balance_minutes"], 30)
        self.assertEqual(group["reserved_minutes"], 90)

        # 2. One transfer (partial minutes from A to not-yet-started B).
        self.store.transfer_minutes(a, b, 20)
        group = self.store.get_group(group_id)
        self.assertEqual(group["balance_minutes"], 30)
        self.assertEqual(group["reserved_minutes"], 90)
        exp_a = self.store.get_experiment(a)["experiment"]
        exp_b = self.store.get_experiment(b)["experiment"]
        self.assertEqual(exp_a["reserved_minutes"], 30)
        self.assertEqual(exp_b["reserved_minutes"], 60)

        # 3. One partial settlement of A.
        self.store.start_experiment(a)
        self.store.settle_experiment(a, 25)

        # 4. Reconcile: opening == balance + reserved + consumed.
        report = self.store.reconcile(group_id)
        self.assertEqual(report["opening_minutes"], 120)
        self.assertEqual(report["balance_minutes"], 35)
        self.assertEqual(report["reserved_minutes"], 60)
        self.assertEqual(report["consumed_minutes"], 25)
        self.assertEqual(
            report["balance_minutes"] + report["reserved_minutes"] + report["consumed_minutes"],
            report["opening_minutes"],
        )
        self.assertTrue(report["balanced"])
        self.assertEqual(report["difference_minutes"], 0)


if __name__ == "__main__":
    unittest.main()
