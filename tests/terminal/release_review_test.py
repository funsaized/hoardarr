"""Examples of contradictions the offline release review must reject."""
from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from release_evidence import digest, seal
from release_review import (PROTECTED, check_inputs, dashboard_scope, installed_run, package_witness, prior_hold,
                            retained_trials, timing_cut, validate_decision)


class Review(unittest.TestCase):
    def test_installed_repeat_needs_an_interruption_and_its_own_recording(self):
        row = dict(key=["devvm", "companion", 5000, "daemon-paint"],
                   completed=["live7-5000"], interrupted=[])
        self.assertEqual(installed_run("live7", 5000, [row]), ("live7-5000", "live7500-id"))
        row["completed"] = ["live7b-5000"]
        with self.assertRaisesRegex(ValueError, "Unidentified"):
            installed_run("live7", 5000, [row])
        row["interrupted"] = ["live7-5000"]
        self.assertEqual(installed_run("live7",5000,[row]), ("live7b-5000","live7b5000-id"))
        row["completed"].append("live7c-5000")
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            installed_run("live7",5000,[row])

    def setUp(self):
        check = dict(status="PASS", finding="Test observation", evidence=["logs/run"])
        self.files = {"logs/run"}
        self.row = dict(stage="milestone7", prior="test", signer="Astra", production=False,
                        date="2026-12-21", scope="Unit test", recovery="Use fixture",
                        risks=["Test only"], decision="ACCEPT",
                        checks={k: deepcopy(check) for k in PROTECTED | {"performance"}})

    def check(self):
        validate_decision(self.row, "milestone7", "test", self.files)

    def test_a_partial_timing_run_is_allowed_only_at_the_interim_review(self):
        missing = [["devvm", "companion", 5000, "suite"]]
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            timing_cut(self.row, 7, missing)
        self.row.update(decision="ACCEPT WITH EXCEPTIONS",
                        timebox=dict(as_of="2026-12-21T22:00:00Z", pending=missing,
                                     required_before="milestone8"))
        for status in ("PASS", "FAIL"):
            self.row["checks"]["unfinished_timings"] = dict(status=status)
            with self.assertRaisesRegex(ValueError, "untested"):
                timing_cut(self.row, 7, missing)
        self.row["checks"]["unfinished_timings"]["status"] = "UNTESTED"
        timing_cut(self.row, 7, missing)
        with self.assertRaisesRegex(ValueError, "untested"):
            timing_cut(self.row, 7, [*missing, ["demo", "paged", 500, "suite"]])
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            timing_cut(self.row, 7, missing, supplement=True)
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            timing_cut(self.row, 8, missing)

    def test_trial_follow_up_is_append_only(self):
        original = dict(sources={"reader": "same"}, logs=[dict(file="failed", exit=1)])
        final = deepcopy(original)
        final["logs"].insert(0, dict(file="rerun", exit=0))
        retained_trials(original, final)
        for edited in (dict(final, sources={}), dict(final, logs=final["logs"][:1]),
                       dict(final, logs=final["logs"] * 2)):
            with self.assertRaisesRegex(ValueError, "earlier timing"):
                retained_trials(original, edited)
        final["logs"][1]["exit"] = 0
        with self.assertRaisesRegex(ValueError, "earlier timing"):
            retained_trials(original, final)

    def test_retirement_keeps_all_six_operations_and_no_tunnel(self):
        from release_inventory import FIXED
        effects = {op: "src/owner/fixed.ts → cli/main.ts " + form for op, form in FIXED.items()}
        surface = dict(v2=dict(effects=effects), artifacts=dict(dashboard=None, tunnel=None))
        dashboard_scope({}, surface, False)
        for file in ("deploy/devvm/hoardarr-board-tunnel@.service", "deploy/board/stock/icon"):
            with self.assertRaisesRegex(ValueError, "dashboard source"):
                dashboard_scope({file: ["0o100644", "0"*64]}, surface, False)
        effects["operations.preview"] = effects["operations.run"]
        with self.assertRaisesRegex(ValueError, "typed operation"):
            dashboard_scope({}, surface, False)

    def test_candidate_and_timing_inputs_must_match_after_retirement(self):
        from storage import runtime_sources
        hashes = runtime_sources()
        original = {name: ["0o100644", sha] for name, sha in hashes.items()}
        retained = {"terminal/hoardarr": hashes["terminal/hoardarr"]}
        check_inputs(original, hashes, retained)
        with self.assertRaisesRegex(ValueError, "Different candidate file"):
            check_inputs(original, hashes, {"terminal/hoardarr": "a"*64})
        del hashes["terminal/owner.mjs"]
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            check_inputs(original, hashes, retained)

    def test_a_timing_regression_cannot_borrow_another_profiles_witness(self):
        from release_comparison import compare
        from verify_results import APPROVED, measurement_bytes
        baseline = json.loads(measurement_bytes(APPROVED))
        current = dict(measured_gates=deepcopy(baseline["measured_gates"]), runs={}, attempts=[])
        for gate in current["measured_gates"]:
            for entry in gate["by_profile"]:
                entry["status"] = "UNTESTED"
        cold, = [g for g in current["measured_gates"] if g["gate"] == "cold"]
        cell = next(e for e in cold["by_profile"]
                    if (e["profile"], e["reader"], e["size"]) == ("demo", "companion", 500))
        cell["status"] = "FAIL"
        current["attempts"].append(dict(qualification=["demo", "companion", 5000, "suite"],
                                        file="failed", failed_phase="suite", elapsed="Infinity",
                                        error="timeout", failed_gates=["cold"]))
        with self.assertRaisesRegex(ValueError, "matching trial"):
            compare(current, {"approved": baseline})
        current["attempts"][0]["qualification"][2] = 500
        report = compare(current, {"approved": baseline})
        self.assertEqual(report["counts"], {"FAIL": 1, "UNTESTED": 391})
        self.assertEqual(report["transitions"]["approved"]["PASS to FAIL"], 1)
        cold["by_profile"].pop()
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            compare(current, {"approved": baseline})

    def test_no_credit_for_a_missing_or_unindexed_log(self):
        self.check()
        self.row["checks"]["controls"]["evidence"] = []
        with self.assertRaisesRegex(ValueError, "without evidence"):
            self.check()
        self.row["checks"]["controls"]["evidence"] = ["logs/elsewhere"]
        with self.assertRaisesRegex(ValueError, "Unindexed"):
            self.check()

    def test_the_terminal_only_image_has_no_owner_listener_or_duplicate_effect(self):
        exact = dict(application=300, manifest="a"*64)
        rows = [dict(installed=300, manifest=exact["manifest"], compatible=False),
                dict(research="installed validator", protected_agents=2,
                     private_sockets=3, external_page_requests=0),
                dict(units=19, compatibility_units=[]),
                dict(tcp_listeners=0, commands=1, messages=1, live_slots=1, replay="unchanged"),
                dict(recording="proof.cast")]
        self.assertEqual(package_witness(map(json.dumps, rows), exact, False), rows[-1])
        for i, change in [(0, dict(manifest="b"*64)), (1, dict(external_page_requests=1)),
                          (2, dict(compatibility_units=["old.socket"])), (3, dict(messages=2)),
                          (3, dict(commands=2)), (3, dict(tcp_listeners=1))]:
            edited = deepcopy(rows)
            edited[i].update(change)
            with self.assertRaises(ValueError):
                package_witness(map(json.dumps, edited), exact, False)

    def test_a_bounded_timing_miss_is_still_a_failure(self):
        observation = self.row["checks"]["performance"]
        observation.update(status="FAIL")
        with self.assertRaisesRegex(ValueError, "Unacknowledged"):
            self.check()
        self.row["decision"] = "ACCEPT WITH EXCEPTIONS"
        with self.assertRaisesRegex(ValueError, "Unexplained"):
            self.check()
        observation.update(impact="Slow", mitigation="Wait for current", follow_up="Remeasure")
        self.check()
        self.assertEqual(observation["status"], "FAIL")

    def test_review_cannot_waive_safety_or_authorize_deployment(self):
        self.row["decision"] = "ACCEPT WITH EXCEPTIONS"
        for name in PROTECTED:
            for status in ("FAIL", "UNTESTED"):
                self.row["checks"][name].update(status=status)
                with self.assertRaisesRegex(ValueError, "Unresolved safety check"):
                    self.check()
            self.row["checks"][name].update(status="PASS")
        self.row["production"] = True
        with self.assertRaisesRegex(ValueError, "scope"):
            self.check()

    def test_retirement_requires_a_separate_decision_on_the_reviewed_candidate(self):
        self.row["stage"] = "retirement"
        with self.assertRaisesRegex(ValueError, "verdict"):
            validate_decision(self.row, "retirement", "test", self.files)
        self.row["decision"] = "GO"
        validate_decision(self.row, "retirement", "test", self.files)
        with self.assertRaisesRegex(ValueError, "chain"):
            validate_decision(self.row, "retirement", "different", self.files)

    def test_supplementary_release_cannot_lose_original_failure(self):
        with TemporaryDirectory() as private:
            base = Path(private)
            (base / "logs").mkdir()
            hold = base / "logs/hold7c"
            cast = base / "replay.cast"
            cast.write_text("Failed test")
            package = dict(runtime="0"*64, demo="1"*64, compose="2"*64)
            hold.write_text(json.dumps(dict(milestone=7, signer="Astra", verdict="HOLD", **package,
                            checks=[dict(status="FAIL", evidence={"replay.cast": digest(cast)})])))
            directory = base / "evidence/7C"
            directory.parent.mkdir(mode=0o700)
            bundle = seal(directory, 7, dict(source="3"*64, **package),
                          [("original", base, name) for name in ("logs/hold7c", "replay.cast")])
            entry = dict(evidence=bundle["sha256"], decision_file=digest(hold))
            self.assertEqual(prior_hold(base, entry), bundle)
            (directory / "replay.cast").write_text("Passed test")
            with self.assertRaisesRegex(ValueError, "Changed evidence"):
                prior_hold(base, entry)


if __name__ == "__main__":
    unittest.main()
