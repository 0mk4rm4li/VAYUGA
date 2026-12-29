"""Tests for the shared flag/progress system and its API endpoints."""

import os
import unittest

import progress


IDS = ["a", "b", "c", "d"]


class ProgressModuleTest(unittest.TestCase):
    def setUp(self):
        os.environ.pop("ROTOR_MASTER_KEY", None)
        progress.init(IDS)

    def test_fresh_run_is_empty_and_locked(self):
        self.assertEqual(progress.solved_ids(), [])
        self.assertFalse(progress.all_solved())
        self.assertFalse(progress.unlocked())

    def test_fragment_hidden_until_solved(self):
        self.assertIsNone(progress.part("a"))
        progress.record("a")
        self.assertTrue(progress.part("a"))
        self.assertEqual(progress.solved_ids(), ["a"])

    def test_combined_flag_shape_and_order(self):
        for i in IDS:
            progress.record(i)
        flag = progress.combined_flag()
        self.assertTrue(flag.startswith("RR{") and flag.endswith("}"))
        self.assertEqual(flag.count("-"), len(IDS) - 1)

    def test_combined_flag_unlocks_only_when_all_solved(self):
        progress.record("a")
        self.assertEqual(progress.try_unlock(progress.combined_flag()), (False, ""))
        for i in IDS:
            progress.record(i)
        self.assertEqual(progress.try_unlock(progress.combined_flag()), (True, "flag"))
        self.assertTrue(progress.unlocked())

    def test_master_key_unlocks_without_solving(self):
        os.environ["ROTOR_MASTER_KEY"] = "secret-master"
        progress.init(IDS)
        self.assertEqual(progress.try_unlock("secret-master"), (True, "master"))
        self.assertTrue(progress.unlocked())

    def test_wrong_submission_rejected(self):
        for i in IDS:
            progress.record(i)
        self.assertEqual(progress.try_unlock("RR{nope}"), (False, ""))
        self.assertEqual(progress.try_unlock(""), (False, ""))
        self.assertFalse(progress.unlocked())

    def test_fragments_change_between_runs(self):
        progress.record("a")
        first = progress.part("a")
        progress.init(IDS)
        progress.record("a")
        self.assertNotEqual(first, progress.part("a"))  # overwhelmingly likely with random hex


class ProgressApiTest(unittest.TestCase):
    def setUp(self):
        os.environ["ROTOR_MASTER_KEY"] = "api-master"
        import app
        self.scenario_ids = list(app.scenarios.SCENARIOS)
        progress.init(self.scenario_ids)
        self.client = app.app.test_client()

    def test_vulnerabilities_counts_and_gates_flag(self):
        r = self.client.get("/api/vulnerabilities").get_json()
        self.assertEqual(r["count"], 0)
        self.assertEqual(r["total"], len(self.scenario_ids))
        self.assertNotIn("combined_flag", r)   # not revealed until all solved
        self.assertTrue(r["has_master"])

    def test_walkthrough_locked_then_unlocked_by_master(self):
        self.assertFalse(self.client.get("/api/walkthrough").get_json()["unlocked"])
        bad = self.client.post("/api/submit-flag", json={"flag": "wrong"}).get_json()
        self.assertFalse(bad["ok"])
        ok = self.client.post("/api/submit-flag", json={"flag": "api-master"}).get_json()
        self.assertTrue(ok["ok"] and ok["via"] == "master")
        w = self.client.get("/api/walkthrough").get_json()
        self.assertTrue(w["unlocked"])
        self.assertEqual(len(w["solutions"]), len(self.scenario_ids))

    def test_combined_flag_revealed_and_accepted_when_all_solved(self):
        for sid in self.scenario_ids:
            progress.record(sid)
        v = self.client.get("/api/vulnerabilities").get_json()
        self.assertTrue(v["all_solved"])
        self.assertIn("combined_flag", v)
        ok = self.client.post("/api/submit-flag", json={"flag": v["combined_flag"]}).get_json()
        self.assertTrue(ok["ok"] and ok["via"] == "flag")


if __name__ == "__main__":
    unittest.main()
