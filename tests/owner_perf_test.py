"""Deterministic checks for the appliance timing gates. No guest or credentials required."""

from unittest import TestCase
from unittest.mock import patch
from pathlib import Path
import json
import tempfile

from owner_perf import authority, bench, metrics as m, native, report


class Qualification(TestCase):
    def test_frozen_comparison_uses_the_oracles_own_operation_catalog(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            needed = {
                "src/requests.ts",
                "deploy/board/service.ts",
                "deploy/board/reference.js",
                "deploy/board/operations.json",
                "deploy/devvm/pins.json",
                "extensions/models/_lib/requests.ts",
            }
            for name in needed | {"deploy/board/unrelated.json", "cache/runtime.ts"}:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.touch()
            self.assertEqual(set(native.frozen_modules(root)), {root / name for name in needed})

    def test_extra_four_tab_observations_need_separate_complete_contiguous_censuses(self):
        def segment(before):
            fixture = dict(movies=380, episodes=120, receipts=268)
            return [
                dict(op="setup"),
                dict(op="census", pending=before, **fixture),
                dict(op="job", keyVersion=1, pending=before + 1),
                dict(op="recensus", pending=before + 1, **fixture),
            ]

        primary, more = segment(830), segment(831)
        record = report.load_population([primary, more], 500)
        self.assertTrue(record["ok"])
        self.assertEqual(record["jobs"], 2)
        self.assertFalse(report.load_population([primary, segment(832)], 500)["ok"])
        self.assertFalse(report.load_population([primary, more[:-1]], 500)["ok"])
        self.assertFalse(report.load_population([primary, more[:2] + more[3:]], 500)["ok"])

    def test_mark_inventory_denies_missing_extra_replaced_and_duplicate_versions(self):
        created = "2026-12-12T15:47:59.000Z"
        first = ["m-1@2026-12-12T15:46:59.000Z", 1, created]
        second = ["m-2@2026-12-12T15:45:59.000Z", 1, created]
        with (
            patch.object(Path, "read_text", return_value=str(int(authority.timestamp(created)))),
            patch.object(authority, "query") as query,
        ):
            query.return_value = []
            self.assertEqual(authority.marks(500, 0)["marks"], 0)
            query.return_value = [second, first]
            self.assertEqual(authority.marks(500, 2)["marks"], 2)
            for wrong in (
                [first],
                [first, second, second],
                [first, first],
                [first, [second[0], 2, created]],
                [first, ["m-2@" + created, 1, created]],
                [second, [first[0].replace("m-1", "m-3"), 1, created]],
            ):
                query.return_value = wrong
                with self.assertRaises(AssertionError):
                    authority.marks(500, 2)

    def test_unread_visit_without_a_confirmed_reply_keeps_its_timeout(self):
        metric, = m.expected(bench.Trial("ack", 1))
        visit = dict(mode="ack", op="files", index=0, error="timeout", input=True)
        late = dict(mode="ack", op="receipt-proof", index=0, error="TimeoutError")
        rows = [
            dict(visit, segment=1),
            dict(visit, segment=2, issued=2500),
            dict(late, segment=2),
            dict(op="confirmed-mark", marks=1, segment=2),
        ]
        result = m.summarize(rows, metric, "baseline")
        self.assertEqual((result["n"], result["errors"], result["trials"]), (2, 2, [None, None]))
        self.assertEqual(m.summarize(rows, metric, "candidate")["missing"], 1)
        self.assertEqual(m.summarize([dict(visit, input=False)], metric, "baseline")["missing"], 1)
        complete = [visit, dict(op="ack", index=0, marks=1, durable=8800)]
        self.assertEqual(m.summarize(complete, metric, "baseline")["trials"], [8800])

    def test_successive_receipts_must_acknowledge_exactly_one_new_mark_per_open(self):
        trial = bench.Trial("receipt", 1, 390)
        file = dict(op="files", index=0, width=390, ms=75)
        mark = dict(
            op="receipt",
            index=0,
            width=390,
            marks=101,
            status=200,
            version=1,
            started=1000,
            trigger=90,
            durable=1100,
            created=1650,
            verified=2850,
            errorBound=0.1,
        )
        self.assertTrue(report.evidence([file, mark], trial)["ok"])
        for key, value in (("marks", 102), ("version", 2), ("created", 900), ("status", 409)):
            self.assertFalse(report.evidence([file, dict(mark, **{key: value})], trial)["ok"])
        self.assertFalse(report.evidence([mark], trial)["ok"])
        self.assertFalse(report.evidence([file, mark, mark], trial)["ok"])
        self.assertEqual(
            [(x.op, x.field, x.limit) for x in m.expected(trial)],
            [("files", "ms", 500), ("receipt", "durable", 2000)],
        )

    def test_ready_navigation_checks_the_trusted_input_and_retains_expiry(self):
        row = dict(op="previous", readyBeforeInput=True, readyAtInput=True, ms=52)
        self.assertFalse(report.ready_inputs([]))
        self.assertTrue(report.ready_inputs([dict(op="setup"), row]))
        for key in ("readyBeforeInput", "readyAtInput"):
            self.assertFalse(report.ready_inputs([row, dict(row, **{key: False})]))
            self.assertFalse(report.ready_inputs([{k: v for k, v in row.items() if k != key}]))
        expired = dict(row, error="timeout", ms=1992)
        self.assertTrue(report.ready_inputs([expired]))
        metric = m.Metric("previous", "ms", 1, 200, protect=True)
        self.assertEqual(m.summarize([expired], metric, "baseline")["errors"], 1)

    def test_due_trace_reports_observation_times_relative_to_input(self):
        row = dict(
            op="due",
            index=2,
            started=30045,
            clockOffset=25,
            prior=10000,
            sourceTime=27000,
            ms=9.125,
        )
        trace = report.example([row], [], "due", "ms")
        self.assertEqual(
            trace["markers"],
            {
                "priorObservation": -20020,
                "dueAt": -20,
                "currentObservation": -3020,
                "finish": 9.125,
            },
        )

    def test_real_due_observations_need_new_current_receipt_evidence(self):
        trial = bench.Trial("strict", 2)
        row = dict(
            op="due",
            width=1440,
            index=0,
            status=200,
            enabled=1,
            errorBound=0.2,
            expiredFor=25,
            prior=100,
            sourceTime=20100,
            age=40,
            policyAge=55000,
        )
        self.assertFalse(report.evidence([row, row], trial)["ok"])
        self.assertTrue(report.evidence([row, dict(row, index=1)], trial)["ok"])
        for k, v in (("expiredFor", -3), ("sourceTime", 100), ("policyAge", 60000), ("enabled", 0)):
            self.assertFalse(report.evidence([row, dict(row, index=1, **{k: v})], trial)["ok"])

    def test_forced_expiry_rejects_a_background_renewal_during_the_hold(self):
        trial = bench.Trial("expiry", 1)
        row = dict(
            op="due",
            width=1440,
            index=0,
            status=200,
            enabled=1,
            errorBound=0.2,
            expiredFor=25,
            prior=100,
            sourceTime=20136,
            age=320,
            policyAge=3000,
            held=200,
            releasing=20135.8,
            released=20136.4,
            after=20457,
        )
        self.assertTrue(report.evidence([row], trial)["ok"])
        for k, v in (
            ("sourceTime", 13368),
            ("held", 20200),
            ("releasing", 20000),
            ("after", 20100),
        ):
            self.assertFalse(report.evidence([dict(row, **{k: v})], trial)["ok"])

    def test_return_save_requires_both_a_real_commit_and_a_timely_response(self):
        trial = bench.Trial("idle90", 1)
        rows = []
        for width in bench.DEVICES:
            rows.append(
                dict(
                    op="idle90",
                    width=width,
                    index=0,
                    away=90000,
                    started=100000,
                    created=60000,
                    commit=60100,
                    verified=60500,
                    version=1,
                    current=True,
                    actionable=True,
                    prior=60,
                    usable=63,
                )
            )
            rows.append(
                dict(
                    op="return-save",
                    width=width,
                    index=0,
                    version=1,
                    status=200,
                    started=100200,
                    created=100900,
                    commit=101000,
                    verified=102500,
                    onDisk=800,
                    durable=2039,
                    errorBound=0.2,
                )
            )
        self.assertTrue(report.evidence(rows, trial)["ok"])
        metrics = [metric for metric in m.expected(trial) if metric.op == "return-save"]
        for metric, expected in zip(metrics, ("pass", "fail"), strict=True):
            result = m.summarize(rows[:2], metric, "candidate")
            self.assertEqual(m.judge(metric, trial.mode, result, None)[0], expected)
        rows[-1]["durable"] = 799
        self.assertFalse(report.evidence(rows, trial)["ok"])

    def test_two_tab_save_needs_commit_and_later_paint(self):
        trial = bench.Trial("save", 1)
        sample = dict(
            op="save",
            width=1440,
            index=0,
            version=1,
            started=50,
            created=200,
            commit=300,
            status=200,
            errorBound=0.1,
            pending=40,
            onDisk=250,
            durable=270,
            accepted=290,
            completion=370,
            readerPaint=120,
            writerPaint=100,
            ms=120,
            proofMs=200,
        )
        self.assertTrue(report.evidence([sample], trial)["ok"])
        for k, v in (
            ("readerPaint", 290),
            ("writerPaint", -5),
            ("commit", None),
            ("completion", 120),
            ("version", 2),
            ("accepted", 210),
            ("durable", 100),
            ("onDisk", 12),
        ):
            self.assertFalse(report.evidence([dict(sample, **{k: v})], trial)["ok"])

    def test_transfer_detection_and_paint_have_distinct_time_origins(self):
        trial = bench.Trial("transfer", 1)
        row = dict(
            op="transfer",
            width=1440,
            index=0,
            started=100,
            observed=1060,
            clockOffset=40,
            errorBound=0.3,
            paint=1145,
            detection=1000,
            observation=45,
            ms=1045,
        )
        self.assertTrue(report.evidence([row], trial)["ok"])
        for key, value in (("observed", 40), ("clockOffset", 0), ("ms", 45), ("observation", 3)):
            self.assertFalse(report.evidence([dict(row, **{key: value})], trial)["ok"])

    def test_guest_clock_step_cannot_shorten_observation_to_paint(self):
        trial = bench.Trial("transfer", 1)
        # A 100 ms step during the interval. The smallest offset gives
        # the longest possible wait from guest observation to host paint.
        sample = dict(
            op="transfer",
            width=1440,
            index=0,
            clockSamples=[dict(offset=100, error=0.25), dict(offset=0, error=0.5)],
            clockOffset=-0.5,
            clockSpan=100.75,
            errorBound=0.5,
            providerAt=100,
            started=99.5,
            observed=1100,
            paint=1137,
            detection=1000,
            observation=37.5,
            ms=1037.5,
        )
        self.assertTrue(report.evidence([sample], trial)["ok"])
        for change in (
            dict(clockSamples=sample["clockSamples"][:1]),
            dict(clockOffset=20, started=120, observation=17, ms=1017),
            dict(clockSpan=0),
            dict(providerAt=105),
        ):
            self.assertFalse(report.evidence([{**sample, **change}], trial)["ok"])

    def test_cross_clock_save_uses_both_ends_of_commit_interval(self):
        trial = bench.Trial("save", 1)
        sample = dict(
            op="save",
            width=1440,
            index=0,
            version=1,
            status=200,
            clockSamples=[dict(offset=0, error=0.5), dict(offset=100, error=0.5)],
            clockOffset=-0.5,
            clockSpan=101,
            errorBound=0.5,
            committedAt=300,
            started=50,
            created=200,
            commit=299.5,
            onDisk=350.5,
            pending=30,
            durable=390,
            accepted=400,
            proofMs=600,
            completion=410,
            writerPaint=150.5,
            readerPaint=160.5,
            ms=160.5,
        )
        self.assertTrue(report.evidence([sample], trial)["ok"])
        for change in (
            dict(onDisk=249.5),
            dict(durable=340),
            dict(committedAt=301),
            dict(writerPaint=99),
        ):
            self.assertFalse(report.evidence([{**sample, **change}], trial)["ok"])

    def test_episode_needs_delivery_and_painted_receipt_after_acceptance(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            marks = dict(
                accepted=1500,
                acceptedPaint=1550,
                tickStart=1600,
                tickEnd=2500,
                runStart=2501,
                runEnd=14500,
                verified=16000,
                receiptPaint=18000,
                missingNoStore=0,
            )
            self.assertFalse(report.completion(root)["ok"])

            def recorded(**changes):
                (root / "completion.json").write_text(json.dumps({**marks, **changes}))
                return report.completion(root)["ok"]

            self.assertTrue(recorded())
            self.assertFalse(recorded(missingNoStore=1))
            self.assertFalse(recorded(verified=12000))
            self.assertFalse(recorded(receiptPaint=None))
            self.assertFalse(recorded(acceptedPaint=-1))

    def test_race_requires_verified_commits_inside_and_outside_the_same_rebuild(self):
        row = dict(
            op="race",
            before=1,
            start=4,
            held=5,
            board=7,
            external=9,
            released=11,
            confirmed=16,
            after=20,
            current=dict(pending=10),
        )
        recovery = dict(op="recovery", kind="race", pending=11)
        self.assertTrue(report.race([row, recovery])["ok"])
        self.assertFalse(report.race([row, dict(recovery, pending=10)])["ok"])
        for key, wrong in [("before", 4), ("board", 4), ("external", 12), ("after", 15)]:
            self.assertFalse(report.race([dict(row, **{key: wrong}), recovery])["ok"])

    def test_host_pressure_does_not_adjust_read_and_paint_measurements(self):
        row = dict(
            op="restart",
            index=3,
            started=800,
            nav=200,
            clockOffset=100,
            usable=2400,
            prior=700,
            timings=dict(firstByte=2, firstRead=450, finalRead=2160, afterRead=40),
            hostStallMs=dict(cpu=500, io=20, memory=10),
        )
        trace = report.example(
            [row],
            [dict(stage="launch", at=950, ms=200), dict(stage="page", at=3200, ms=50)],
            "restart",
            "usable",
        )
        self.assertEqual(trace["markers"]["firstByte"], 202)
        self.assertEqual(trace["markers"]["firstRead"], 650)
        self.assertEqual(trace["markers"]["finish"], 2400)
        self.assertEqual(trace["spans"], [dict(stage="launch", lane="concurrent", end=250, ms=200)])
        self.assertEqual(report.layout([row])["hostStallMs"]["cpu"]["p95"], 500)

    def test_stress_requires_an_overlap_for_every_query_on_both_versions(self):
        series = dict.fromkeys(
            ("today", "library", "search", "detail", "transfers", "term", "selection"), [2] * 100
        )
        fixture = dict(
            buildMs=100,
            validationMs=50,
            memory={},
            warmups=4,
            change=900,
            samples=100,
            overlaps=dict.fromkeys(series, 1),
            series=series,
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            def evaluate():
                return next(
                    r
                    for r in report.stress(root)
                    if r["size"] == 25000 and r["kind"] == "shelf" and r["load"] == "concurrent"
                )["ok"]

            for version in ("candidate", "baseline"):
                path = root / f"{version}-25000-shelf-concurrent.json"
                path.write_text(json.dumps(fixture))
            self.assertTrue(evaluate())
            fixture["overlaps"]["today"] = 0
            path.write_text(json.dumps(fixture))
            self.assertFalse(evaluate())

    def test_parallel_trace_uses_commit_origin_and_only_correlated_requests(self):
        rows = [
            dict(
                op="save",
                index=i,
                started=120,
                clockOffset=20,
                errorBound=0.5,
                ms=i,
                completion=200 + i,
                onDisk=200,
                writerPaint=4,
                readerPaint=i,
                trace="write",
                writerTrace="a",
                readerTrace="b",
            )
            for i in range(1, 101)
        ]
        spans = [
            dict(stage="http", id="other", at=140, ms=10),
            dict(stage="http", id="write", at=350, ms=240),
            dict(stage="notice", at=372, ms=0),
            dict(stage="http", id="b", at=390, ms=10),
            dict(stage="notice", at=396, ms=0),
        ]
        sample = report.example(rows, spans, "save", "ms")
        self.assertEqual(sample["index"], 95)
        self.assertEqual(sample["markers"]["readerPaint"], 295)
        self.assertEqual(sample["markers"]["finish"], 295)
        self.assertEqual(
            [(s["lane"], s["end"]) for s in sample["spans"]],
            [("request", 250), ("concurrent", 272), ("reader", 290)],
        )
        for row in rows[:6]:
            row["error"] = "timeout"
        self.assertEqual(report.example(rows, spans, "save", "ms")["error"], "timeout")

    def test_nearest_rank_counts_errors_and_missing_trials(self):
        d = m.stats([*range(1, 96), None, -float("inf"), float("nan"), None, None], 101)
        self.assertEqual((d["p50"], d["p95"], d["p99"], d["worst"]), (50, 95, None, None))
        self.assertEqual((d["errors"], d["missing"]), (5, 1))
        case = m.Metric("back", "ms", 100, limit=100, protect=True)
        current = m.stats([68] * 100)
        self.assertEqual(m.judge(case, "navigation", current, m.stats([47] * 100)), ("fail", 67))
        self.assertEqual(m.judge(case, "navigation", current, m.stats([48] * 100)), ("pass", 68))
        self.assertEqual(m.judge(case, "navigation", current, m.stats([48] * 99))[0], "missing")

    def test_per_trial_cold_ratio_and_failed_requests(self):
        key = m.Metric("cold", "usable", 5, every=True)
        frame = dict(op="cold", usable=30000, today=True, current=True)
        late = dict(frame, errors=1, timeouts=1, error="content")
        baseline = m.summarize([frame] * 4 + [late], key, "baseline")
        self.assertEqual(baseline["errors"], 1)
        self.assertIsNone(baseline["trials"][4])
        self.assertIsNone(baseline["p95"])
        self.assertEqual(baseline["eventual"][4], 30000)

        def judge(last):
            candidate = m.summarize([dict(frame, usable=1900)] * 4 + [last], key, "candidate")
            return m.judge(key, "cold", candidate, baseline)[0]

        self.assertEqual(judge(dict(frame, usable=10000)), "pass")
        self.assertEqual(judge(dict(frame, usable=10001)), "fail")
        self.assertEqual(judge(dict(late, usable=2000)), "fail")
        baseline = m.summarize([frame] * 4 + [dict(late, current=False)], key, "baseline")
        self.assertEqual(judge(dict(frame, usable=10000)), "fail")

    def test_acceptance_and_paint_use_independent_evidence(self):
        row = dict(op="save", error="timeout", version=1, status=200, commit=510, durable=700)
        for metric in m.expected(bench.Trial("save", 1)):
            counters = m.summarize([row], metric, "candidate")
            self.assertEqual(counters["errors"], int(metric.field != "durable"))
            missing = m.summarize([dict(row, commit=None)], metric, "candidate")
            self.assertEqual(missing["errors"], 1)
            replay = m.summarize([dict(row, version=2)], metric, "candidate")
            self.assertEqual(replay["errors"], 1)

    def test_successful_http_with_expired_policy_is_not_usable(self):
        rows = [dict(op="due", ms=24000, error="expired", status=200)]
        result = m.summarize(rows, m.Metric("due", "ms", 1), "baseline")
        self.assertEqual(result["expired"], 1)
        self.assertEqual(result["errors"], 1)
        self.assertIsNone(result["p95"])
        self.assertEqual(result["wire"]["p95"], 24000)

    def test_tail_and_each_window(self):
        trial = bench.Trial("four", 250)
        metrics = list(m.expected(trial))
        first = metrics[0]
        for series, expected in (
            ([25] * 999, "fail"),
            ([25] * 989 + [1000] * 11, "fail"),
            ([25] * 990 + [1000] * 10, "pass"),
        ):
            self.assertEqual(m.judge(first, "four", m.stats(series), None)[0], expected)
        rows = [
            dict(op=k.op, ms=20, tab=tab)
            for tab in range(4)
            for k in metrics
            for _ in range(k.minimum // 4)
        ]
        self.assertTrue(m.fairness(rows, trial)["ok"])
        rows[0]["tab"] = 1
        self.assertFalse(m.fairness(rows, trial)["ok"])

    def test_idle_precedes_open_loop_writes_and_each_job_advances_the_real_census_once(self):
        cases = [list(bench.schedule(n)) for n in (500, 5000)]
        self.assertEqual(sorted(cases[0], key=lambda t: t[2]), sorted(cases[1], key=lambda t: t[2]))
        self.assertEqual(len(cases[0]), len({t[2] for t in cases[0]}))
        for size, plan in zip((500, 5000), cases):
            order = [stage for stage, _, _ in plan]
            self.assertLess(order.index("soak"), order.index("load"))
            self.assertLess(order.index("write"), order.index("load"))
            self.assertEqual(order.index("write") < order.index("soak"), size == 500)
        initial = dict(op="census", movies=380, episodes=120, receipts=268, pending=30)
        final = dict(initial, op="recensus")
        pair = [initial, final]
        self.assertTrue(report.population(pair, 500, idle=True)["ok"])
        self.assertFalse(report.population(pair, 500, idle=False)["ok"])
        self.assertFalse(report.population(pair, 5000, idle=True)["ok"])
        self.assertFalse(report.population(pair[::-1], 500, idle=True)["ok"])
        final["pending"] = 32
        self.assertFalse(report.population(pair, 500, idle=True)["ok"])
        jobs = [dict(op="job", pending=i, keyVersion=1) for i in (32, 31)]
        active = [initial, *jobs, final]
        self.assertTrue(report.population(active, 500, idle=False)["ok"])
        self.assertFalse(report.population(active, 500, idle=True)["ok"])
        for bad in (
            dict(keyVersion=2),
            dict(error="timeout"),
            dict(pending=31),
            dict(pending=None),
        ):
            rows = [initial, dict(jobs[0], **bad), jobs[1], final]
            self.assertFalse(report.population(rows, 500, idle=False)["ok"])

    def test_change_seen_before_next_in_every_tab(self):
        rows = [
            dict(op="progress", time=10, progress=76),
            dict(op="job", commit=20, pending=1),
            dict(op="progress", time=30, progress=77),
        ]
        for tab in range(4):
            rows.extend(
                [
                    dict(op="caught-up", tab=tab),
                    dict(op="observed", tab=tab, progress=76, pending=1, paint=25),
                    dict(op="observed", tab=tab, progress=77, pending=1, paint=35),
                ]
            )
        self.assertTrue(m.transitions(rows)["ok"])
        rows[0]["clockSpan"] = 16
        self.assertEqual(len(m.transitions(rows)["misses"]), 4)
        del rows[0]["clockSpan"]
        rows[-3]["tab"] = 0
        self.assertFalse(m.transitions(rows)["ok"])
        rows[-3]["tab"] = 3
        # Both progress values painted in tab 3, but the conversation link
        # did not. A count in a Transfers response cannot satisfy that gate.
        for r in rows[-2:]:
            del r["pending"]
        self.assertEqual(m.transitions(rows)["misses"], [["job", 0, 3]])
        rows[-1]["pending"] = 1
        rows[-2]["paint"] = 30
        self.assertEqual(m.transitions(rows)["misses"], [["progress", 0, 3]])

    def test_traffic_counts_deferred_failures_and_rebuilds(self):
        body = dict(bytes=234000, requests=14, events=0, streamBytes=0, errors=0)
        rows = [
            dict(op="traffic", **body, idle=dict(body), idleSummary={"errors": 0}) for _ in range(5)
        ]
        self.assertTrue(report.traffic(rows)["ok"])
        rows[-1]["idle"]["errors"] = 1
        self.assertFalse(report.traffic(rows)["ok"])
        setup = [dict(op="setup", time=50)]
        events = [dict(at=49, stage="refresh"), dict(at=60, stage="http")]
        self.assertTrue(report.service(setup, events)["ok"])
        events.append(dict(at=61, stage="refresh"))
        self.assertFalse(report.service(setup, events)["ok"])

    def test_soak_needs_all_viewers_continuous_accounting_and_reconciliations(self):
        mb = 1024**2
        rows = [
            {
                "op": "warm" if not i else "end" if i == 180 else "resources",
                "time": i * 10000,
                "memory.current": 300 * mb,
                "socketMemory": 60 * mb,
                "CPUUsageNSec": i * 500000000,
                "socketCPU": i * 100000000,
                "io": {"rbytes": i * mb, "wbytes": i * 200},
                "accepts": 30 + i // 2,
                "MainPID": 51,
                "NRestarts": 0,
                "tabs": [dict(bytes=i * 1024, requests=i, errors=0) for _ in range(4)],
            }
            for i in range(181)
        ]
        spans = [dict(stage="inventory", at=i * 13000) for i in range(139)]
        result = m.resources(rows, spans, 4, True)
        self.assertTrue(result["ok"])
        self.assertEqual((result["cpuPct"], result["peakMiB"]), (6, 360))
        self.assertFalse(m.resources(rows, spans[1::2], 4, True)["ok"])
        self.assertFalse(m.resources(rows[:-1], spans, 4, True)["ok"])
        rebuilt = [*spans, dict(stage="refresh", at=1000000)]
        self.assertFalse(m.resources(rows, rebuilt, 4, True)["ok"])
        for fields in ({"MainPID": 90}, {"tabs": []}, {"memory.current": 1500 * mb}):
            changed = [*rows]
            changed[20] = dict(changed[20], **fields)
            self.assertFalse(m.resources(changed, spans, 4, True)["ok"])
        for fields in ({"accepts": 1}, {"accepts": 300}, {"CPUUsageNSec": 2 * 10**12}):
            changed = [*rows[:-1], dict(rows[-1], **fields)]
            self.assertFalse(m.resources(changed, spans, 4, True)["ok"])
        for row in rows[-6:]:
            row["socketMemory"] += 101 * mb
        self.assertFalse(m.resources(rows, spans, 4, True)["ok"])

    def test_dropped_trace_is_not_evidence_and_one_task_is_not_recurring(self):
        rows = [
            dict(op="setup", time=50),
            dict(op="detail", tasks=[60], trace="read"),
            dict(op="tab", tasks=[60]),
        ]
        events = [dict(at=60, stage="http", id="another")]
        self.assertFalse(report.service(rows, events)["ok"])
        events.append(dict(at=70, stage="http", id="read"))
        self.assertTrue(report.service(rows, events)["ok"])
        self.assertEqual(report.layout(rows)["tasksOver50"], 1)
