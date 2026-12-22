"""Tests of measurement boundaries and fail-closed checks. No Swamp processes."""
import json
from pathlib import Path
import tempfile
import unittest

from gates import (check_file, check_rows, verify_changes, idle_misses, recovery_misses, transport_misses,
                   presentation_misses, interaction_misses, outage_misses, return_misses)
from storage import audit, committed


class Scoring(unittest.TestCase):
    def test_idle_requires_current_page_and_preserves_numeric_failure_timings(self):
        from idle import check_warmup
        with tempfile.TemporaryDirectory() as folder:
            trace = Path(folder)/"trace"
            trace.write_text('{"perf":1,"stage":"failure","at":123,"query":"private"}\n')
            check_warmup(dict(kind="page", freshness="current"), trace)
            for packet in (dict(kind="unavailable"),dict(kind="page",freshness="stale"),
                           dict(kind="delta",freshness="current"),dict(kind="private")):
                with self.assertRaisesRegex(AssertionError, "without a current page") as err:
                    check_warmup(dict(packet, key="private"), trace)
                self.assertIn('"at":123', str(err.exception))
                self.assertNotIn("private", str(err.exception))

    def test_milestone_acceptance_keeps_known_misses_and_rejects_overreach(self):
        from verify_results import verify_exceptions
        runs = {}
        groups = {}
        for group,profile,size,reader,metric,value in [
                ("first_visible_key","devvm",500,"companion","first_echo_cold_p95_ms",50.566),
                ("ssh_frames","compose",5000,"companion","dropped_frames",15),
                ("paged_reader","demo",5000,"paged","single_p95_ms",4971.61)]:
            miss = dict(metric=metric,observed=value)
            groups[group] = {group:[miss.copy()]}
            check = dict(size=size,reader=reader,mode="direct",rtt=80,misses=[miss])
            runs[group] = dict(profile=profile,stage="qualification",status="FAIL",checks=[check])
        approval = dict(exceptions=groups,default_reader="companion",original_criteria="FAIL",
                        milestone_3_authorized=False)
        report = dict(format=2,milestone=2,acceptance=approval,runs=runs)
        self.assertEqual(verify_exceptions(report),[])
        self.assertTrue(all(r["status"]=="FAIL" for r in runs.values()))
        runs["another"] = runs["ssh_frames"]
        self.assertEqual(verify_exceptions(report),["another"])
        with self.assertRaises(ValueError):
            verify_exceptions(report | dict(acceptance=approval | dict(milestone_3_authorized=True)))
        check = runs["paged_reader"]["checks"][0]
        check["reader"] = "companion"
        with self.assertRaises(ValueError):
            verify_exceptions(report)
        check["reader"] = "paged"
        check["misses"][0]["metric"] = "invalid_evidence"
        groups["paged_reader"]["paged_reader"][0]["metric"] = "invalid_evidence"
        with self.assertRaises(ValueError):
            verify_exceptions(report)

    def test_documented_files_cover_every_profile_exactly_once(self):
        from score_profiles import filename
        from verify_results import required
        names = {filename(*key) for key in required()}
        self.assertEqual(len(names),54)
        self.assertTrue({"500-companion.jsonl","500-paged-revisions.jsonl",
                         "vm-5000-session-clients.jsonl","container-5000-companion-continuity.jsonl"} <= names)

    def test_fresh_run_has_no_inherited_passes_and_rejects_a_partial_log(self):
        from score_profiles import collect
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            report = collect([folder])
            self.assertEqual(len(report["coverage"]),54)
            for row in report["coverage"]+report["measured_gates"]:
                self.assertEqual(row["status"],"UNTESTED")
            (folder/"500-companion.jsonl").write_text("{")
            with self.assertRaisesRegex(ValueError,"cannot be scored"):
                collect([folder])

    def test_misses_survive_repeats_and_empty_groups_stay_untested(self):
        from verify_results import summarize,required
        first,second,*_ = required()
        rows = summarize({first:["FAIL","PASS"],second:["PASS"]})
        self.assertEqual([row["status"] for row in rows[:3]],["FAIL","PASS","UNTESTED"])


class SwampReaderSelection(unittest.TestCase):
    def test_shared_launchers_keep_the_query_session_by_default(self):
        import argparse
        from terminal_readers import reader_argument
        from verify_results import PROFILES
        for profile, readers in PROFILES.items():
            parser = argparse.ArgumentParser(exit_on_error=False)
            reader_argument(parser,profile)
            self.assertEqual(parser.parse_args([]).reader, "companion")
            for reader in readers:
                self.assertEqual(parser.parse_args([reader]).reader, reader)
            for reader in {"session","paged","companion","bad"} - set(readers):
                with self.assertRaises(argparse.ArgumentError):
                    parser.parse_args([reader])

    def test_missing_or_changed_companion_never_chooses_the_official_cli(self):
        from storage import digest
        from terminal_readers import verify_reader
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/"swamp-reader"
            for companion in (None, path):
                with self.assertRaises(ValueError):
                    verify_reader("companion",companion,"0"*64,digest)
            path.write_bytes(b"fixture")
            pin = digest(path)
            verify_reader("companion",path,pin,digest)
            path.write_bytes(b"replacement")
            with self.assertRaises(ValueError):
                verify_reader("companion",path,pin,digest)
            verify_reader("paged",None,pin,digest)
            verify_reader("session",None,pin,digest)

    def test_default_inventory_check_cannot_substitute_a_different_reader_or_writer(self):
        from acceptance_matrix import default_launches, reader_results
        pins = dict(swamp=dict(sha256="stock", derivative=dict(sha256="native"),
                               reader=dict(sha256="candidate",version="test")))
        meta = dict(reader="companion", size=500, sha256="candidate", writer_sha256="stock")
        sample = dict(profile="demo")
        probe = dict(profile="demo", size=500, arguments=["500","--read-only"])
        report = dict(default_launches={"demo":probe}, read_only={"demo":[meta,sample]})
        self.assertNotIn(("demo",500),default_launches(report,pins))
        self.assertIn(("compose",500),default_launches(report,pins))
        for wrong in (dict(reader="paged"),dict(writer_sha256="candidate"),
                      dict(sha256="stock"),dict(size=5000)):
            with self.assertRaises(ValueError):
                default_launches(dict(report, read_only={"demo":[meta | wrong,sample]}),pins)
        scores = reader_results(report,[dict(reader="companion",status="FAIL"),
                                       dict(reader="companion",status="PASS"),
                                       dict(reader="paged",status="FAIL")],pins)
        self.assertEqual(scores["qualification_by_reader"]["companion"]["status"], "FAIL")
        self.assertEqual(scores["qualification_by_reader"]["paged"]["status"], "FAIL")
        self.assertEqual(scores["qualification_by_reader"]["session"]["status"], "UNTESTED")
        probe["arguments"].insert(1,"companion")
        with self.assertRaises(ValueError):
            default_launches(report,pins)


class PagedMemory(unittest.TestCase):
    def test_heap_switch_is_local_to_explicit_service_trials(self):
        from storage import service_flags
        self.assertEqual(service_flags("paged"), [])
        self.assertEqual(service_flags("paged", trace=True), ["--v8-flags=--trace-gc-nvp"])
        self.assertEqual(service_flags("paged","compact"), ["--v8-flags=--optimize-for-size"])
        self.assertEqual(service_flags("paged","growth"), ["--v8-flags=--heap-growing-percent=40"])
        for reader in ("session","companion"):
            self.assertEqual(service_flags(reader), ["--v8-flags=--optimize-for-size"])
            self.assertEqual(service_flags(reader,trace=True),
                             ["--v8-flags=--optimize-for-size,--trace-gc-nvp"])
            with self.assertRaises(ValueError):
                service_flags(reader,"growth")
        with self.assertRaises(ValueError):
            service_flags("paged","unknown")

    def test_heap_trial_cannot_replace_a_default_run(self):
        from verify_results import heap_policy, paged_memory_coverage
        base = dict(reader="paged")
        control = dict(base,diagnostic_service_flags=["--heap-growing-percent=40"])
        heap_policy(base)
        heap_policy(control,"growth")
        for meta,policy in [(control,None),(control,"compact"),(base,"growth"),
                            (dict(control,reader="session"),"growth")]:
            with self.subTest(meta=meta,policy=policy), self.assertRaises(ValueError):
                heap_policy(meta,policy)
        for data in (dict(trials=["missing"]), dict(default=["duplicate","duplicate"])):
            with self.assertRaises(ValueError):
                paged_memory_coverage(dict(diagnostics=dict(paged_memory=data),runs={}),{})


class FunctionalEvidence(unittest.TestCase):
    def test_scheduling_timeout_is_not_replaced_by_recovery_or_a_successful_repeat(self):
        from acceptance_matrix import pressure
        from verify_results import scheduling_results, scheduling_summary
        timeout = dict(elapsed="Infinity", competitors=4, timeouts=1)
        attempt = dict(id="guest", elapsed="Infinity", scheduling_timeout=timeout)
        meta = dict(comparison={}, size=5000, reader="session", storage="DevVM durable 9p")
        data = [dict(guest_offset_ms=1), {}, meta, dict(competitors=0)]
        report = dict(attempts=[attempt], diagnostics=dict(scheduling={"guest": data}))
        [failure] = scheduling_results(report)
        self.assertTrue(failure["incomplete"])
        repeat = dict(failure, status="PASS", evidence="repeat", incomplete=False, failures=[])
        self.assertEqual(pressure([failure, repeat], "devvm", 4, 1),
                         ("FAIL", ["guest", "repeat"]))
        summary = scheduling_summary(dict(scheduling_results=[failure, repeat]))
        self.assertEqual(summary["four_workers"], dict(passed=1, failed=1, interrupted=["guest"]))
        self.assertEqual(summary["baseline"], dict(passed=0, failed=0, interrupted=[]))
        timeout.update(recovered=True, recovery_ms=100, at_release=[{}], after_release=[{}])
        with self.assertRaisesRegex(ValueError, "No current reply"):
            scheduling_results(report)
        timeout["cumulative_evidence"] = dict(matched=["observed", "generation", "rows"],
            current=1, confirmed=1, inventories_per_read=1, age_ms=dict(max=1200, n=1))
        self.assertEqual(scheduling_results(report), [failure])
        timeout["elapsed"] = 0
        with self.assertRaises(ValueError):
            scheduling_results(report)

    def test_only_numeric_timings_from_this_load_condition_survive_a_timeout(self):
        from continuity import timing_tail
        with tempfile.TemporaryDirectory() as folder:
            trace = Path(folder) / "trace"
            trace.write_text('{"perf":1,"stage":"publish","at":1}\n')
            offset = trace.stat().st_size
            with trace.open("a") as stream:
                for i in range(43):
                    print(json.dumps(dict(perf=1, stage="page", at=i, ms=.2, depth="omit",
                                          detail="omit"), separators=(",", ":")), file=stream)
                stream.write('{"perf":1,"stage":"unknown"}\n{"perf":1,"stage":"discard"')
            self.assertEqual(timing_tail(trace, offset),
                             [dict(stage="page", at=i, ms=.2) for i in range(3,43)])

    def test_after_timeout_checks_same_service_and_still_raises(self):
        import contextlib
        import io
        from unittest.mock import Mock, patch
        from continuity import scheduling
        with tempfile.TemporaryDirectory() as directory:
            lib = Mock(profile=dict(storage="DevVM durable 9p", size=5000))
            lib.trace = Path(directory) / "trace"
            lib.trace.touch()
            lib.__enter__ = Mock(return_value=lib)
            lib.__exit__ = Mock(return_value=False)
            lib.reads.return_value = 3
            lib.evidence.return_value = dict(current=12)
            lib.server.poll.return_value = None
            lib.launch.return_value = "test-client"
            with (patch("stability.competition", side_effect=lambda n: contextlib.nullcontext()),
                  patch("stability.measure", side_effect=[{}, AssertionError("Expected 'Current'")]),
                  patch("startup.Probe") as p, contextlib.redirect_stdout(io.StringIO()) as log,
                  self.assertRaisesRegex(AssertionError, "Expected 'Current'")):
                scheduling(lib, 30)
            row = json.loads(log.getvalue().splitlines()[-1])["scheduling_timeout"]
            self.assertTrue(row["recovered"])
            self.assertEqual((row["competitors"], row["elapsed"]), (4, "Infinity"))
            p.return_value.wait.assert_any_call("Current", 60)
            p.return_value.wait.assert_any_call("Archive 2")
            lib.start.assert_not_called()
            lib.stop.assert_called_once()

    def test_refresh_cost_uses_confirmed_publications_and_entire_service_scope(self):
        from verify_results import paged_refresh_costs
        sample = dict(viewers=1, seconds=1800, scopes=[dict(cpu_percent=25), dict(cpu_percent=.1)],
                      reads=dict(publish=150, inventory=301, hint=999))
        runs = dict(cli=dict(stage="qualification", mode="suite",
                             rows=[dict(reader="paged",size=5000),sample]))
        [cost] = paged_refresh_costs(runs)
        self.assertEqual(cost["cpu_s_per_publication"], 3)
        self.assertEqual(cost["estimated_interval_s"], 30)
        self.assertEqual(cost["lease_s"], 20)
        sample["reads"]["inventory"] = 299
        with self.assertRaises(ValueError):
            paged_refresh_costs(runs)

    def test_earlier_failure_or_missing_size_survives_repeated_signal_loss(self):
        from acceptance_matrix import lost_signals
        def sample(n, elapsed):
            return [{}, dict(size=n, hint_loss=dict(latency_ms=dict(p95=elapsed)))]
        traces = {"small": sample(500, 1000), "compose-large": sample(5000, 1500)}
        self.assertEqual(lost_signals(traces, "demo"), ("UNTESTED", ["small"]))
        traces["large"] = sample(5000, 1500)
        self.assertEqual(lost_signals(traces, "demo")[0], "PASS")
        traces["other"] = sample(500, 1001)
        traces["repeat"] = sample(500, 500)
        self.assertEqual(lost_signals(traces, "demo")[0], "FAIL")

    def test_storage_policies_and_deliberate_load_are_separate(self):
        from acceptance_matrix import pressure
        case = dict(reader="session", profile="kvm", size=500, competitors=0,
                    status="PASS", storage="ram", evidence="guest")
        trials = [case, case.copy(), dict(case,storage="9p",competitors=4,status="FAIL")]
        self.assertEqual(pressure(trials,"kvm",0,2)[0], "UNTESTED")
        trials.append(dict(case,storage="9p"))
        self.assertEqual(pressure(trials,"kvm",0,2), ("PASS", ["guest"]))
        self.assertEqual(pressure(trials,"kvm",4,2)[0], "FAIL")


class WriterClock(unittest.TestCase):
    def test_first_character_comparison_cannot_waive_other_failures(self):
        from verify_results import echo_comparison
        key = dict(profile="devvm", reader="companion", size=500)
        coverage = [dict(key, mode="suite", status="FAIL")]
        miss = dict(metric="first_echo_corrupt_p95_ms", observed=54, limit=50)
        check = dict(key, misses=[miss])
        trial = dict(stage="qualification", profile="devvm", checks=[check],
                     rows=[dict(ms=dict(input_armed_corrupt=dict(p95=12),
                                        first_echo_corrupt=dict(p95=54)))])
        loaded = dict(evidence="control", size=500, competitors=4, status="FAIL",
                      failures=[dict(metric="warm_echo_p95_ms", observed=76)])
        report = dict(runs={"probe": trial}, attempts=[], scheduling_results=[loaded])
        saved = json.dumps(report)
        result = echo_comparison(report, coverage)
        self.assertEqual(json.dumps(report), saved)
        self.assertFalse(result["adopted"])
        self.assertEqual(result["scheduling"][0]["proposed"], "FAIL")
        row = result["qualification"][0]
        self.assertEqual((row["original"], row["proposed"]), ("FAIL", "PASS"))
        self.assertEqual(row["highest_p95_ms"], dict(armed=12, first_echo=54))
        for metric in ("input_armed_p95_ms", "dropped_frames", "missed_inputs",
                       "first_echo_warm", "timeouts", "historical_p95_ms"):
            check["misses"] = [miss, dict(metric=metric, observed=51)]
            self.assertEqual(echo_comparison(report, coverage)["qualification"][0]["proposed"], "FAIL")
        check["misses"] = [miss]
        coverage.append(dict(key, mode="clients", status="UNTESTED"))
        self.assertEqual(echo_comparison(report, coverage)["qualification"][0]["proposed"], "UNTESTED")
        report["attempts"].append(dict(id="interrupted", qualification=["devvm","companion",500,"clients"]))
        self.assertEqual(echo_comparison(report, coverage)["qualification"][0]["proposed"], "FAIL")

    def test_guest_calibration_uses_the_clock_offset_from_the_shortest_round_trip(self):
        from verify_results import calibration
        pairs = [[20,1]]*9 + [[8,-6]]
        host = dict(clock_samples=10,uncertainty_ms=8,guest_offset_ms=-6,
                    calibration_ms=pairs,host_load=[3,4,3])
        guest = dict(load=[1,0,0])
        calibration(host,guest)
        for changes in (dict(guest_offset_ms=1),dict(calibration_ms=pairs[:-1]),
                        dict(uncertainty_ms=7),dict(host_load=[])):
            with self.assertRaises(ValueError):
                calibration(host | changes,guest)

    def test_unchanged_inventory_can_outlive_the_visible_page(self):
        from expiry import strict_deadline
        displayed, latest = 1797886760949, 1797886761975
        attempted = 1797886781060.8203
        self.assertGreater(attempted, displayed + 20000)
        trace = [json.dumps(dict(perf=1, stage="publish", observed=observed, at=observed+5),
                            separators=(",",":")) for observed in [displayed, latest]]
        self.assertEqual(strict_deadline(displayed, []), displayed + 20000)
        self.assertEqual(strict_deadline(displayed, trace), latest + 20000)
        for early in ([attempted, latest+20001, latest+20002],
                      [latest+20001, attempted, latest+20002],
                      [latest+20001, latest+20002, latest]):
            with self.assertRaisesRegex(ValueError, "service lease"):
                outage_misses(dict(size=5000,reader="companion",samples=[[-30.57,1,2]],
                                   strict_checks_ms=[[displayed,latest,*early]]))

    def test_pending_inventory_must_also_expire_before_strict_recovery(self):
        from expiry import blocked_until
        # An inventory in flight at the stop can still return a current page
        # after the prior publication has expired. Preserve the original
        # badge deadline and exercise a distinct, fully expired strict read.
        published, pending = 1797897432622, 1797897433377
        resumed = 1797897452829
        strict = published + 20000
        self.assertLess(strict, resumed)
        self.assertLess(resumed, pending + 20000)
        self.assertEqual(blocked_until(strict, None), strict)
        panel = (pending+101.2, pending+102.1)
        for clocks in (panel, panel[::-1]):
            deadline = blocked_until(strict, clocks)
            self.assertEqual(deadline, pending+20103)
            self.assertEqual(blocked_until(deadline+1, clocks), deadline+1)
            for i in range(3):
                readings = [deadline+10] * 3
                readings[i] = resumed
                with self.assertRaisesRegex(ValueError, "in-flight inventory"):
                    outage_misses(dict(size=500,reader="companion",samples=[[-33,20,24]],
                                       strict_checks_ms=[[published,published,*readings]],
                                       hold_deadlines_ms=[deadline]))

    def test_earlier_source_deadline_binds_even_when_wall_clock_steps(self):
        from expiry import expiry_lags
        for wall,elapsed,expected in [(19.860,19.960,-40),(20.020,19.920,20),
                                      (19.920,20.020,20)]:
            lag, pair = expiry_lags(20000,0,wall,elapsed)
            self.assertAlmostEqual(lag,expected)
            self.assertEqual(pair,[round(t*1000-20000,3) for t in (wall,elapsed)])
        with self.assertRaisesRegex(ValueError,"incorrect expiry"):
            outage_misses(dict(size=500,reader="session",samples=[[-80,5,10]],
                               deadline_lags_ms=[[-80,20]]))

    def test_offset(self):
        t, bounds = committed(100008, [(100, 42, .00002), (100.025, 42, .00002)])
        self.assertAlmostEqual(t, 58.008)
        self.assertEqual(bounds, [.04, 0, 25])

    def test_slow_batch_with_an_earlier_adjustment(self):
        # The full command took 26 s. The write itself is unambiguous.
        t, bounds = committed(125009, [(100, 42, .00001), (125, 42.4, .00002),
                                        (125.025, 42.4, .00002), (126, 42.4, .00002)])
        self.assertAlmostEqual(t, 82.609)
        self.assertEqual(bounds, [.04, 400, 25])

    def test_ambiguous(self):
        for samples in (
            [(100, 42, 0), (100.025, 42.01, 0)],
            [(100, 42, 0), (100.025, 42, 0), (100, 41, 0), (100.025, 41, 0)],
            [(100, 42, 0), (101, 42, 0)],
            [(101, 42, 0), (101.002, 42, 0)],
        ):
            with self.subTest(samples=samples), self.assertRaises(ValueError):
                committed(100008, samples)


class Qualification(unittest.TestCase):
    def test_guest_output_rejects_serial_truncation_replay_and_damaged_files(self):
        from guest import read_sample
        from guest_run import publish
        payload = {"samples":[[180,234,91.25]]*8000}
        with tempfile.TemporaryDirectory() as folder:
            share = Path(folder)
            marker = publish(share,0,payload)
            self.assertLess(len(marker),100)
            self.assertEqual(read_sample(share,0,marker+"\n"),payload)
            with self.assertRaises(FileExistsError):
                publish(share,0,payload)
            for index,bad in ((1,marker),(0,marker[:-1]),(0,marker+" extra")):
                with self.assertRaises(ValueError):
                    read_sample(share,index,bad)
            path = share/"sample-0.json"
            original = path.read_bytes()
            for data in (original[:-1], original.replace(b"234",b"230")):
                path.write_bytes(data)
                with self.assertRaisesRegex(ValueError,"changed during transfer"):
                    read_sample(share,0,marker)
            path.rename(share/"copy")
            path.symlink_to("copy")
            with self.assertRaisesRegex(ValueError,"Missing guest result"):
                read_sample(share,0,marker)

    def test_latest_id_is_only_a_diagnostic(self):
        from verify_results import latest_samples
        meta = dict(reader="session",size=500,comparison=dict(projectionSha256="b"*64))
        series = dict(n=100,p50=5,p95=7,p99=8,max=10)
        # A real edit can leave the newest ID unchanged. Record a miss without
        # declaring the edit invisible, or accepting a truncated observation.
        probes = dict(first_ms=4,quiet_cpu_s=.35,changed=98,quiet_ms=series,after_write_ms=series)
        stats = dict(processes=1,writes=100,shapes=dict(scoped=probes,any=probes))
        after = dict(size=500,resources=1890,projectionSha256="a"*64,
                     descriptorsSha256="1"*64,entriesSha256="2"*64)
        run = dict(reader="session",size=500,latest=stats,comparison_after=after)
        latest_samples(meta,run)
        series["n"] = 99
        with self.assertRaisesRegex(ValueError,"timings"):
            latest_samples(meta,run)
        series["n"] = 100
        after["projectionSha256"] = "b"*64
        with self.assertRaisesRegex(ValueError,"No change"):
            latest_samples(meta,run)

    def test_fault_only_suppresses_hint_changes(self):
        from hint_loss import filter_frame
        original = b'{"hint":"' + b'1'*64 + b'"}\n'
        changed = original.replace(b'1',b'2')
        first = previous = None
        for frame,event in ((original,b'1'),(changed,b'+'),(changed,b'='),(original,b'+')):
            result, first, previous, logged = filter_frame(frame,first,previous)
            self.assertEqual((result,first,previous,logged),(original,original,frame,event))
        for data in (b'{"session":1}\n',b'{"results":[{"hint":null}],"limited":false}\n',
                     b'{"matched":2,"count":3,"limited":false}\n'):
            self.assertEqual(filter_frame(data,first,previous),(data,first,previous,b""))
        for invalid in (b'{"hint":null}\n',original[:-1],original[:-2]+b',"more":true}\n'):
            with self.assertRaises(ValueError):
                filter_frame(invalid,first,previous)

    def test_loss_proof_needs_a_real_change_and_a_stable_delivered_hint(self):
        from benchmark import quantiles
        from verify_results import loss_samples
        before = dict(resources=1890,size=500,projectionSha256="a"*64,
                      descriptorsSha256="b"*64,entriesSha256="c"*64)
        meta = dict(size=500,reader="companion",comparison=before)
        fault = dict(hidden_changes=100, relayed_hints=320, distinct_delivered=1,
                     fields=["written","ack","current_cells"],samples_ms=[[1700,1850,1950]]*100,
                     latency_ms=quantiles([250]*100))
        reads = dict(processes=1,inventory=300,target=100)
        run = dict(meta,hint_loss=fault,reads=reads,
                   evidence=dict(confirmed=101,current=102,age_ms=quantiles([90]*102)),
                   comparison_after=dict(before,projectionSha256="d"*64))
        loss_samples(meta,run)
        for invalid in (dict(reads=dict(reads,notice=1)),dict(comparison_after=before),
                        dict(hint_loss=dict(fault,distinct_delivered=2)),
                        dict(hint_loss=dict(fault,hidden_changes=0))):
            with self.assertRaises(ValueError):
                loss_samples(meta,run | invalid)

    def test_session_diagnostics_require_100_launches_and_matching_capabilities(self):
        from verify_results import component_samples
        counters = dict(n=100,p50=1,p95=2,p99=3,max=4)
        frame = dict.fromkeys(("first_ms","output_ms","wall_ms","decode_ms","bytes"),counters)
        meta = dict(reader="companion",size=500,comparison=dict(resources=1890))
        shapes = dict(launch=dict(frame,auth_gate_ms=counters),hint=frame,inventory=frame,repeat=frame,
                      connection=dict(cpu_ms=counters))
        stats = dict(processes=100,untimed_scope_probe=1,matched_rows=1890,compared=True,shapes=shapes)
        component_samples(meta,dict(meta,components=stats))
        for invalid in (dict(processes=99),dict(compared=False),dict(matched_rows=1889),
                        dict(shapes=dict(shapes,launch=frame)),
                        dict(shapes=dict(shapes,connection=dict(cpu_ms=dict(counters,n=5))))):
            with self.assertRaises(ValueError):
                component_samples(meta,dict(meta,components=stats | invalid))

    def test_session_profile_checks_every_ordered_descriptor_or_exact_match(self):
        from components import check_inventory
        import hashlib
        rows = [["é",1],["β",2]]
        oracle = dict(resources=2,descriptorsSha256=hashlib.sha256('[["é",1],["β",2]]'.encode()).hexdigest())
        full = dict(limited=False,results=rows)
        match = dict(limited=False,matched=2,count=2)
        check_inventory(full,oracle)
        check_inventory(match,oracle,2)
        for invalid in (dict(full,limited=True), dict(full,results=rows[::-1]), match):
            with self.assertRaises(ValueError):
                check_inventory(invalid,oracle)
        for invalid in (dict(match,matched=3), dict(match,count=1), dict(match,results=[]), full):
            with self.assertRaises(ValueError):
                check_inventory(invalid,oracle,2)

    def test_session_profile_rejects_truncated_and_extra_frames(self):
        from components import timed_reply
        from types import SimpleNamespace
        from shared import clock
        import os
        for data in (b'{"session":1}\n', b'{"session":1}', b'{}\n{}\n'):
            rx,tx = os.pipe()
            with os.fdopen(tx,"wb") as writer:
                writer.write(data)
            with os.fdopen(rx,"rb") as reader:
                peer = SimpleNamespace(stdout=reader)
                if data==b'{"session":1}\n':
                    value,timing = timed_reply(peer,clock())
                    self.assertEqual(value,{"session":1})
                    self.assertEqual(timing["bytes"],len(data))
                else:
                    with self.assertRaises(ValueError):
                        timed_reply(peer,clock())

    def test_cpu_charges_reaped_work_once_across_an_incomplete_scan(self):
        from resources import CpuIntervals
        intervals = CpuIntervals()
        intervals.hz = 100
        self.assertIsNone(intervals.sample(1, 0, 5100, True))
        self.assertAlmostEqual(intervals.sample(1, .1, 5110, True), 100)
        # A 50 CPU-second child vanishes before its parent reaps it.
        self.assertIsNone(intervals.sample(1, .2, 110, False))
        self.assertIsNone(intervals.sample(1, .3, 110, True))
        self.assertAlmostEqual(intervals.sample(1, .4, 5125, True), 50)
        self.assertEqual(intervals.totals(), dict(cpu_s=.25,elapsed_s=.4,
                                                 incomplete_trees=1,counter_regressions=1))
        # Bound intervals to one service and retain actual multi-core work.
        self.assertIsNone(intervals.sample(2, .5, 5, True))
        self.assertAlmostEqual(intervals.sample(2, .6, 35, True), 300)

    def test_delta_reads_require_unchanged_hits_and_an_independent_rebuild(self):
        from verify_results import delta_trial
        def sample(kind, count, fetched):
            return dict(kind=kind, rows=count, bodies=fetched, ms=1, hints=2, inventories=1)
        rows = [dict(size=500,comparison=dict(resources=1890)),
                sample("rebuild",1890,1890),sample("unchanged",1890,0),
                dict(kind="writer",rows=1,ms=2),sample("one",1891,1),sample("unchanged",1891,0),
                dict(kind="writer",rows=250,ms=3),sample("batch",2141,250),sample("unchanged",2141,0),
                dict(kind="agreement",rows=500,ms=2,ok=True)]
        delta_trial(rows)
        for i,change in [(2,dict(bodies=1)), (4,dict(inventories=0)), (6,dict(rows=249)),
                         (7,dict(bodies=251)), (8,dict(rows=1891)), (9,dict(ok=False))]:
            with self.subTest(i=i), self.assertRaises(ValueError):
                delta_trial([*rows[:i],rows[i] | change,*rows[i+1:]])

    def test_profile_requires_both_latency_series_memory_and_service_gc(self):
        from benchmark import quantiles
        from verify_results import diagnostic_coverage, service_profile
        missing = diagnostic_coverage({"diagnostics":{"scheduling":{}}}, {})
        self.assertEqual(len(missing),38)
        self.assertIn(("heap_growth","demo","paged",5000),missing)
        self.assertIn(("heap_compact","demo","paged",500),missing)
        self.assertIn(("heap_default","demo","paged",500),missing)
        self.assertIn(("hint_loss","devvm","companion",5000),missing)
        self.assertIn(("components","demo","paged",500),missing)
        metrics = ("single","burst","single_ack_after_write","burst_ack_after_write")
        timings = {key:list(range(100)) for key in metrics}
        stages = "launch page decode inventory target validate index reconcile publish serialize socket"
        memory = [dict(pairs=i,private_KiB=15,parts_KiB=[dict(Private_Clean=10,Private_Dirty=5)])
                  for i in range(0,101,5)]
        proof = dict(matched=["observed","generation","rows"],inventories_per_read=2,confirmed=100,
                     current=200,age_ms=dict(max=2,n=200))
        sample = dict(cycles=100,reads=dict(notice=200),service_gc_pauses_ms=dict(n=4),
                      evidence=proof,span_ms={key:dict(n=1) for key in stages.split()},
                      times_ms=timings,durations_ms={k:quantiles(v) for k,v in timings.items()},
                      memory=memory)
        service_profile({"reader":"paged"},sample)
        for change in (dict(cycles=99),dict(memory=memory[:-1]),dict(service_gc_pauses_ms=dict(n=0)),
                       dict(evidence=proof | dict(inventories_per_read=1)),
                       dict(times_ms=timings | dict(burst=[1]*100)),
                       dict(memory=[dict(memory[0],private_KiB=14),*memory[1:]])):
            with self.assertRaises(ValueError):
                service_profile({"reader":"paged"},sample | change)

    def test_launch_costs_keep_waiting_distinct_and_a_missing_worker_unknown(self):
        from verify_results import scheduling_costs
        renderer = dict(run_ms=25,runnable_wait_ms=14,observer_wait_ms=4,
                        block_io_ticks=0,physical_read_bytes=0,major_faults=0,guest_steal_ms=20)
        cold = dict(trials=[dict(echo=52, renderer=renderer, edits=[39]+[1]*39,
                                 skipped_prefixes=0, missed_inputs=0, timeouts=0)])
        restart = dict(restart=True,echo=50,historical=501,worker_threads=[],renderer=renderer)
        warm = dict(restart=False,echo=39,renderer=renderer)
        run = dict(size=500,trials=[restart,warm],cold=dict(standard=cold,lite=cold),
                   warm_lite=dict(trials=[warm]))
        costs = scheduling_costs(run)
        self.assertEqual(costs["restart"]["worker_samples"],0)
        self.assertNotIn("worker_runnable_wait_ms",costs["restart"])
        self.assertEqual(costs["restart"]["historical_over_limit"],1)
        self.assertEqual(costs["restart"]["echo_over_limit"],0)
        self.assertEqual(costs["cold"]["echo_over_limit"],1)
        self.assertEqual(costs["cold"]["echo_ms"]["p95"],52)
        self.assertEqual(costs["cold"]["guest_steal_ms"]["max"],20)
        self.assertEqual(costs["cold"]["worst_prefix_per_launch_ms"]["max"],39)
        for field in ("skipped_prefixes", "missed_inputs", "timeouts"):
            cold["trials"][0][field] = 1
            self.assertEqual(scheduling_costs(run)["cold"]["worst_prefix_per_launch_ms"]["p95"],
                             "Infinity")
            cold["trials"][0][field] = 0
        restart["worker_threads"] = [renderer,renderer]
        large = scheduling_costs(dict(run,size=5000))
        self.assertEqual(large["restart"]["worker_runnable_wait_ms"]["max"],28)
        self.assertEqual(large["restart"]["historical_over_limit"],0)
        self.assertEqual(large["cold"]["echo_over_limit"],0)
        renderer["observer_wait_ms"]=-1
        with self.assertRaises(ValueError):
            scheduling_costs(run)

    def test_diagnostic_pair_requires_both_states_and_the_measured_scheduler_time(self):
        from benchmark import quantiles
        from verify_results import scheduling_samples
        trials = [dict(restart=v, armed=5, echo=35, current=200,
                       renderer=dict(runnable_wait_ms=1)) for v in (True,False)]
        arm = {k:quantiles([trials[0][k]]) for k in ("armed","echo","current")}
        run = dict(cpus=[0,1,2,3], competitors=4, trials=trials, renderer_wait_ms=quantiles([1,1]),
                   measurements={"echo":quantiles([35,35])}, by_state={"warm":arm,"restart":arm})
        scheduling_samples(run)
        for change in (dict(trials=trials[::-1]),dict(cpus=[3,3,3,3]),
                       dict(renderer_wait_ms=quantiles([0,1]))):
            with self.assertRaises(ValueError):
                scheduling_samples(run | change)
        row = dict(order=0,armed=8,echo=40,edits=[32]+[2]*39,gaps=[50]*38,
                   skipped_prefixes=1,missed_inputs=0,timeouts=0)
        cold = dict(trials=[row], armed_ms=quantiles([8]),echo_ms=quantiles([40]),
                    all_edits_ms=quantiles(row["edits"]),later_edits_ms=quantiles(row["edits"][1:]),
                    gap_ms=quantiles(row["gaps"]),skipped_prefixes=1,missed_inputs=0,timeouts=0)
        run.update(cold={"standard":cold,"lite":cold})
        scheduling_samples(run)
        with self.assertRaisesRegex(ValueError,"Unpaired cold"):
            scheduling_samples(dict(run,cold={"standard":cold}))
        for trial in trials + [row]:
            trial.update(stolen_cpu_ms=10,renderer=dict(
                runnable_wait_ms=1,observer_wait_ms=2,guest_steal_ms=5))
        run["warm_lite"] = dict(trials=[trials[1]], **arm)
        scheduling_samples(run)
        for key in ("observer_wait_ms","guest_steal_ms"):
            row["renderer"][key] = -1
            with self.assertRaises(ValueError):
                scheduling_samples(run)
            row["renderer"][key] = 0
        cold["skipped_prefixes"] = 0
        with self.assertRaisesRegex(ValueError,"Lost cold timing failures"):
            scheduling_samples(run)

    def test_contended_echo_and_restoration_misses_stay_separate_from_the_control(self):
        from verify_results import scheduling_results
        from benchmark import quantiles
        launch = quantiles([40]*30)
        cold = dict(armed_ms=launch,echo_ms=launch,all_edits_ms=quantiles([3]*1200),
                    gap_ms=quantiles([55]*1170),skipped_prefixes=0,missed_inputs=0,timeouts=0)
        state = dict(armed=launch,echo=launch,current=launch)
        run = dict(size=500,reader="session",competitors=0,trials=[None]*60,
                   cold=dict(standard=cold,lite=cold),by_state=dict(warm=state,restart=state),
                   measurements=dict(historical=quantiles([495]*30)))
        loaded = dict(run,competitors=4,measurements=dict(historical=quantiles([510]*30)),
                      cold=dict(standard=dict(cold,echo_ms=quantiles([51]*30)),lite=cold))
        cases = scheduling_results(dict(diagnostics=dict(scheduling={"direct":[run,loaded]})))
        self.assertEqual([c["status"] for c in cases],["PASS","FAIL"])
        self.assertEqual([m["metric"] for m in cases[1]["failures"]],
                         ["cold_echo_p95_ms","historical_p95_ms"])
        self.assertEqual(cases[1]["lite_failures"],[])
        loaded["warm_lite"] = dict(state,echo=quantiles([72]*30))
        cases = scheduling_results(dict(diagnostics=dict(scheduling={"direct":[run,loaded]})))
        self.assertEqual([m["metric"] for m in cases[1]["lite_failures"]],["warm_echo_p95_ms"])

    def test_scheduling_comparison_requires_matched_cpu_sets_and_all_cold_launches(self):
        from unittest.mock import patch
        from verify_results import scheduling_coverage
        def arm(jobs):
            return dict(cpus=[4,5,6,7],size=500,reader="session",competitors=jobs,
                        cold={"standard":{},"lite":{}},trials=[None]*60)
        pair = [arm(0),arm(4)]
        with patch("verify_results.scheduling_samples"):
            def missing():
                return scheduling_coverage(dict(diagnostics=dict(scheduling={"test":pair})),None)
            self.assertEqual(len(missing()),30)
            pair[1]["trials"] = [None]*58
            self.assertIn(("double","session",500,4), missing())
            pair[1] = dict(arm(4),cpus=[0,1,2,3])
            with self.assertRaisesRegex(ValueError,"CPU sets differ"):
                missing()

    def test_guest_steal_uses_kernel_ticks_across_all_vcpus(self):
        from guest_run import stolen_time
        from unittest.mock import mock_open, patch
        line = "cpu 1 2 3 4 5 6 7 63 8 9\ncpu0 0 0 0 0 0 0 0 5 0 0\n"
        with patch("builtins.open",mock_open(read_data=line)),patch("os.sysconf",return_value=100):
            self.assertEqual(stolen_time(),630)

    def test_kvm_trials_cannot_mix_host_pressure_and_guest_storage_pairs(self):
        from benchmark import quantiles
        from verify_results import kvm_samples
        from unittest.mock import patch
        pin = dict(kernel="arch",vcpus=4)
        profile = dict(pin,swap=False,host_cpus=[4,5,6,7],host_workers=4)
        pair = [dict(restart=True,stolen_cpu_ms=30),dict(restart=False)]
        arms = [dict(size=n,storage=fs,reader="session",trials=pair*30,competitors=4,
                     cold={"standard":{}},stolen_cpu_ms=quantiles([30]*30))
                for n in (500,5000) for fs in ("ram","9p")]
        with patch("verify_results.scheduling_samples"):
            kvm_samples([profile,*arms],pin)
            for rows in ([dict(profile,kernel="other"),*arms], [dict(profile,host_workers=0),*arms],
                         [profile,*arms[:-1],arms[0]], [profile,*arms[:-1]]):
                with self.assertRaises(ValueError):
                    kvm_samples(rows,pin)

    def test_memory_probe_includes_sibling_effect_and_does_not_subtract_the_executable(self):
        from verify_results import memory_samples
        meta = dict(size=500, reader="session", starting_resources=1891)
        part = {"Private_Dirty":8, "Private_Clean":4}
        rows = [dict(peer=bool(i//5%2), cycle=(i+5)//10, elapsed_s=i+1,
                     parts_KiB=[part,part], private_KiB=24, reader_KiB=dict(runtime=4))
                for i in range(35)]
        run = dict(meta, isolated_image=True, before="1"*64, after="1"*64, writer_commands=0,
                   samples=rows, resources=1891)
        memory_samples(meta, run)
        for change in (dict(writer_commands=1),dict(after="2"*64),dict(samples=rows[1:]),
                       dict(samples=rows[:-1]+[dict(rows[-1],private_KiB=20)])):
            with self.assertRaises(ValueError):
                memory_samples(meta, run | change)

    def test_executable_pages_are_included_even_on_tmpfs(self):
        from benchmark import private_mappings
        result = private_mappings([
            "01000-02000 r-xp 000000 00:02 123 /tmp/qa reader\n",
            "Private_Clean: 4 kB\n", "Private_Dirty: 96 kB\n", "Shared_Dirty: 4 kB\n",
            "02000-03000 rw-p 000000 00:00 0\n", "Private_Dirty: 8 kB\n",
            "03000-04000 r--p 000000 00:02 321 /tmp/qa reader.old\n", "Private_Clean: 2 kB\n"
        ], "/tmp/qa reader")
        self.assertEqual(dict(result), {"runtime": 100, "other": 10})
        self.assertEqual(sum(result.values()), 110)

    def test_memory_control_only_replaces_the_test_reader(self):
        import hashlib
        from footprint import isolate
        from types import SimpleNamespace
        for mode in ("companion", "session"):
            with tempfile.TemporaryDirectory() as folder:
                source = Path(folder) / "original"
                source.write_bytes(b"synthetic")
                lib = SimpleNamespace(root=Path(folder), reader=mode, session_path=str(source),
                                      env={"HOARDARR_SWAMP":"writer"},
                                      profile={"sha256":hashlib.sha256(b"synthetic").hexdigest()})
                isolate(lib)
                copy = Path(lib.session_path)
                self.assertFalse(source.samefile(copy))
                self.assertEqual(copy.read_bytes(), source.read_bytes())
                self.assertEqual(lib.env["HOARDARR_SWAMP"],
                                 "writer" if mode == "companion" else str(copy))
                with self.assertRaises(FileExistsError):
                    isolate(lib)

    def test_pipe_stall_observes_automatic_rotation_before_stopping_a_child(self):
        import expiry
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        with tempfile.TemporaryDirectory() as folder:
            lib = SimpleNamespace(trace=Path(folder) / "trace")
            lib.trace.write_text('{"perf":1,"stage":"launch"}\n')
            pane = Mock()
            stages = iter([("publish", 1), ("launch", 2), ("publish", 3),
                           ("evidence", 1), ("publish", 4), ("evidence", 4)])
            def pump(_):
                stage, observed = next(stages)
                with lib.trace.open("a") as trace:
                    print(json.dumps(dict(perf=1, stage=stage, observed=observed)), file=trace)
                return True
            pane.pump.side_effect = pump
            with patch.object(expiry, "query_age", side_effect=[1469, 1470, 1]):
                self.assertIsNone(expiry.await_rotation(lib, pane))
                self.assertIsNotNone(expiry.await_rotation(lib, pane))
            self.assertEqual(pane.pump.call_count, 6)
            pane.wait.assert_called_once_with("Current")

    def test_full_resource_witness_catches_recreation_and_rejects_incomplete_pages(self):
        from read_only import fingerprint
        row = ["", "movies", "type", "owner", "film", "name", "a", 1, 100, 40]
        other = row[:5] + ["second", "b"] + row[7:]
        def page(*records, **flags):
            return {"limited": False, "results": records, **flags}
        before = fingerprint(page(row, other), 2)
        self.assertEqual(before, fingerprint(page(other, row), 2))
        self.assertNotEqual(before, fingerprint(page(row[:6] + ["c"] + row[7:], other), 2))
        for invalid in (page(row), page(row, row), page(row, other, limited=True),
                        page(row, other, nextCursor="more"), page(row[:-1], other)):
            with self.assertRaises(ValueError):
                fingerprint(invalid, 2)

    def test_a_demo_cannot_replace_a_missing_compose_or_guest_inventory(self):
        from verify_results import read_only_coverage
        missing = read_only_coverage(dict(format=2), {})
        self.assertEqual(len(missing),14)
        for profile,reader in [("compose","paged"),("devvm","session"),("demo","companion")]:
            self.assertIn((profile,reader,5000),missing)
        for name,profile in [("demo", "compose"),("compose", "demo"),("guest", "devvm")]:
            report = dict(format=2, read_only={name:[{},dict(profile=profile)]})
            with self.assertRaisesRegex(ValueError,"Wrong read-only environment"):
                read_only_coverage(report,{})

    def test_read_only_proof_requires_stale_and_restored_checks_and_all_resources(self):
        from verify_results import unchanged_inventory
        proof = dict(before="1"*64, after="1"*64, resources=4, viewers=4,
                     kinds=[["artwork","image",1], ["artwork","",2], ["artwork","artwork",1]],
                     denied_drafts=8, denied_requests=2, writer_commands=0,
                     evidence=dict(confirmed=2,current=8,age_ms=dict(n=8,max=240)))
        unchanged_inventory(proof, 2)
        for change in (dict(after="0"*64), dict(resources=2), dict(denied_drafts=4),
                       dict(denied_requests=1), dict(writer_commands=1),
                       dict(evidence=dict(proof["evidence"], confirmed=1)),
                       dict(evidence=dict(proof["evidence"], age_ms=dict(n=8,max=20000)))):
            with self.assertRaises(ValueError):
                unchanged_inventory(proof | change, 2)

    def test_original_page_costs_include_all_launches_and_require_closed_cursor(self):
        import components
        from unittest.mock import patch
        first = dict(results=[1],limited=True,nextCursor="two")
        final = dict(results=[2],limited=False)
        args = ["data","query","true","--json"]
        with patch.object(components,"one",return_value=(final,dict(bytes=15,wall_ms=3))) as read:
            rows, total = components.original_pages(None,args,first,dict(bytes=10,wall_ms=2),2)
            self.assertEqual(rows,[1,2])
            self.assertEqual(total,dict(bytes=25,wall_ms=5,processes=2))
            self.assertEqual(read.call_args.args[1][-3:],["--cursor","two","--json"])
        for bad in (dict(first),dict(first,nextCursor=""),dict(final,results=[])):
            with patch.object(components,"one",return_value=(bad,{})), self.assertRaises(AssertionError):
                components.original_pages(None,args,first,{},2)

    def test_repeated_success_cannot_erase_a_failed_or_missing_trial(self):
        from verify_results import measured_gates, required
        self.assertEqual(len(set(required())),54)
        def matrix():
            return {r["gate"]:r for r in measured_gates(report)}
        record = dict(reader="companion",size=500,rtt=80,misses=[])
        entry = dict(profile="compose",mode="clients",stage="qualification",checks=[record])
        report = dict(runs={"retry":entry}, attempts=[dict(id="lost",failed_gates=["ssh_echo"])])
        self.assertEqual(matrix()["ssh_echo"]["status"],"FAIL")
        self.assertEqual(matrix()["ssh_echo"]["failures"],["lost"])
        self.assertEqual(matrix()["ssh_traffic"]["status"],"UNTESTED")
        self.assertNotIn(["compose","companion",500,"clients"],matrix()["ssh_echo"]["missing"])
        entry["stage"] = "pilot"
        self.assertIn(["compose","companion",500,"clients"],matrix()["ssh_echo"]["missing"])
        entry["stage"] = "earlier"
        record["misses"].append(dict(metric="remote_echo_p95_ms"))
        self.assertEqual(matrix()["ssh_echo"]["earlier_failures"],["retry"])
        self.assertIn(["compose","companion",500,"clients"],matrix()["ssh_echo"]["missing"])
        record["misses"].append(dict(metric="new_unreported_loss"))
        with self.assertRaisesRegex(ValueError, "unreported failure"):
            matrix()

    def test_active_repeat_cannot_replace_the_service_suite(self):
        from verify_results import measured_gates
        def status():
            return next(g for g in measured_gates(report) if g["gate"]=="single_change")
        check = dict(reader="paged",size=5000,misses=[])
        record = dict(profile="compose",stage="repeat",mode="active",checks=[check])
        report = dict(runs={"repeat":record},attempts=[])
        self.assertIn(["compose","paged",5000,"suite"],status()["missing"])
        check["misses"].append(dict(metric="single_p95_ms"))
        self.assertEqual(status()["status"],"FAIL")
        self.assertEqual(status()["failures"],["repeat"])

    def test_gate_cells_keep_sizes_profiles_and_animation_distinct(self):
        from verify_results import measured_gates
        report = dict(attempts=[dict(id="old", qualification=["demo","session",500,"clients"],
                                     failed_gates=["ssh_echo"])], runs={})
        for mode,check in (
            ("suite",dict(misses=[])),
            ("clients",dict(presentation=True,misses=[dict(metric="warm_animation_p95_ms")]))
        ):
            report["runs"][mode] = dict(profile="demo",mode=mode,stage="qualification",
                                         checks=[dict(check,size=500,reader="session")])
        matrix = {gate["gate"]: {(p["profile"],p["reader"],p["size"]):p["status"]
                                  for p in gate["by_profile"]} for gate in measured_gates(report)}
        self.assertEqual(matrix["warm_list"]["demo","session",500], "PASS")
        self.assertEqual(matrix["opening"]["demo","session",500], "FAIL")
        self.assertEqual(matrix["ssh_echo"]["demo","session",500], "FAIL")
        self.assertEqual(matrix["warm_list"]["demo","session",5000], "UNTESTED")
        self.assertEqual(matrix["warm_list"]["devvm","session",500], "UNTESTED")

    def test_freshness_and_return_probes_are_gated_separately(self):
        base = dict(size=500,reader="companion")
        header = dict(base,comparison={})
        stats = dict(n=100,p95=10,max=15)
        expiry = dict(base,samples=[[-35,10,10]]*100,strict_recovery_ms=stats,
                      recovery_cells_ms=stats,stale_after_expiry_ms=stats)
        returned = dict(base,paths={},returns=[],comparison_after={})
        for delay in (90,600):
            returned["returns"].extend(dict(restart=delay==600,parked_s=delay) for _ in range(100))
            returned["paths"][str(delay)] = dict(selection_ms=stats,draft_ms=stats)
        self.assertEqual([r["misses"] for r in check_rows([header,expiry,returned])],[[],[]])
        returned["returns"][-1]["parked_s"] = 590
        expiry["strict_recovery_ms"] = dict(stats,p95=2001)
        results = check_rows([header,expiry,returned])
        self.assertEqual(results[0]["misses"][0]["metric"],"strict_recovery_p95_ms")
        self.assertEqual(results[1]["misses"][0]["metric"],"parked_s")
        del returned["comparison_after"]
        with self.assertRaises(ValueError):
            check_rows([header,expiry,returned])

    def test_qualification_requires_cell_counts_and_full_tree_peaks(self):
        from verify_results import active_measurements
        tree = dict(process_pss_peak_KiB={"deno": 10}, private_KiB=dict(n=2,max=10),
                    cpu_percent=dict(n=1),pss_KiB=dict(n=2))
        counts = dict(edit=1000,preview=100,sample=100,single=100,burst=100)
        run = dict(missed_inputs=0,timeouts=0,dropped_frames=0,inventories_during_keys=1,
                   cell_checks=counts, ms={k:dict(n=n) for k,n in counts.items()},
                   active_and_idle=dict(client=tree,service=tree),sampled_private_peak_KiB=[10,11],
                   reads=dict(processes=1,page=13,inventory=9,target=4,socket=10,socket_bytes=100))
        active_measurements(run)
        for change in (dict(sampled_private_peak_KiB=[10,9]),dict(cell_checks=dict(counts,edit=999)),
                       dict(reads=dict(run["reads"],inventory=0))):
            with self.subTest(change=change), self.assertRaises(ValueError):
                active_measurements(dict(run,**change))

    def test_private_includes_clean_pages_and_children(self):
        from gates import verify_memory
        from benchmark import metrics
        import os
        parts = []
        _, total = metrics(os.getpid(),parts=parts)
        child = dict(Private_Clean=100,Private_Dirty=200)
        details = dict(start=parts, end=[*parts,child], peak=[*parts,child],peak_KiB=total+300)
        row = dict(viewers=0,memory_breakdown_KiB=[details],
                   sampled_private_peak_KiB=[total+300], private_growth_KiB=[300])
        verify_memory(row)
        for key in ("peak","end","start"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                verify_memory(dict(row,memory_breakdown_KiB=[{**details,key:[]}]))
        child["Private_Clean"] = 0
        with self.assertRaises(ValueError):
            verify_memory(row)

    def test_paint_can_precede_ack_but_percentiles_must_use_last_write(self):
        from benchmark import quantiles
        samples = [[kind, i, 2, 20, 500, 20+i, 19.9+i]
                   for i in range(1,101) for kind in ("single","burst")]
        row = dict(writes_ms=dict(fields=["kind","cut","start","last_resource","ack",
                                          "current_cells","pty_read"], samples=samples),
                   ms={kind:quantiles(range(1,101)) for kind in ("single","burst")})
        verify_changes(row)
        row["ms"]["single"]["p95"] = 94
        with self.assertRaises(ValueError):
            verify_changes(row)
        row["ms"]["single"]["p95"] = 95
        samples[-1][1] = 99
        with self.assertRaises(ValueError):
            verify_changes(row)

    def test_only_a_complete_reading_can_support_current(self):
        proof = dict(observed=1000,generation=42,rows=13222)
        census = [dict(proof,stage="inventory",at=1001),dict(proof,stage="reconcile",at=1003)]
        complete = [*census,dict(proof,stage="publish",at=1005)]
        current = dict(stage="evidence",at=1010,observed=1000)
        self.assertEqual(audit([*complete,current,current])["current"],2)
        self.assertEqual(audit([census[0],*complete,current],paged=True)["inventories_per_read"],2)
        with self.assertRaisesRegex(ValueError,"matching inventory"):
            audit([*complete,current],paged=True)
        self.assertEqual(audit([dict(stage="write",generation=43),dict(stage="worker"),
                                *complete,current])["current"],1)
        for events in (
            [current], [dict(stage="hint"),current], [dict(stage="notice"),current],
            [*complete,dict(stage="notice"),current], [*complete,dict(current,at=21000)],
            [*complete,dict(stage="revoke"),current], [*complete,dict(stage="startup"),current],
            [*complete,dict(current,observed=1001)], [*census,current],
            [*census,dict(stage="startup"),complete[-1],current],
            [*complete[1:],current], [*complete,complete[-1],current],
            [dict(census[0],at=999),*complete[1:],current],
            [dict(census[0],at=1004),*complete[1:],current],
            [*census,dict(complete[-1],at=1002),current],
            [*complete,dict(current,at=1004)],
            [*census,dict(stage="discard"),complete[-1],current],
            [dict(census[0],generation=41),*complete[1:],current],
            [dict(census[0],observed=999),*complete[1:],current],
            [*census,dict(complete[-1],rows=0),current],
            [dict(stage="write",generation=43),*complete,current],
            [*complete,dict(stage="worker"),current],
            [*census,dict(stage="failure",depth=1),complete[-1],current],
        ):
            with self.subTest(events=events), self.assertRaises(ValueError):
                audit(events)

    def test_paged_disagreement_needs_a_discard_and_two_new_inventories(self):
        proof = dict(observed=1000,generation=8,rows=500)
        first = dict(proof,stage="inventory",at=1002)
        second = dict(first,at=1003)
        publish = [dict(proof,stage="reconcile",at=1004),dict(proof,stage="publish",at=1005),
                   dict(stage="evidence",observed=1000,at=1010)]
        for changed in (dict(second,rows=499),dict(second,rows=501),dict(second,generation=9)):
            with self.subTest(changed=changed):
                retry = [first,changed,dict(stage="discard")]
                self.assertEqual(audit([*retry,first,second,*publish],paged=True)["confirmed"],1)
                with self.assertRaisesRegex(ValueError,"matching inventory"):
                    audit([first,changed,*publish],paged=True)
                with self.assertRaisesRegex(ValueError,"matching inventory"):
                    audit([*retry,second,*publish],paged=True)
        with self.assertRaisesRegex(ValueError,"Clock reversal"):
            audit([second,first,*publish],paged=True)

    def test_rejected_trace_never_exports_free_text(self):
        with self.assertRaisesRegex(ValueError, "Clock reversal") as error:
            proof = dict(observed=2000,generation=1,rows=1)
            audit([dict(stage="notice",at=40,body="not public")]*30 +
                  [dict(proof,stage="inventory",at=1900,id="private"),
                   dict(proof,stage="reconcile",at=2001)])
        fields = str(error.exception)
        self.assertNotIn("not public",fields)
        self.assertNotIn("private",fields)
        self.assertEqual(fields.count('"stage"'),20)

    def test_archive_requires_both_expiry_clocks_and_matched_proofs(self):
        from verify_results import proof_identity
        summary = dict(confirmed=2,current=1,age_ms=dict(max=14000,n=1),inventories_per_read=1,
                       matched=["observed","generation","rows"])
        proof_identity([dict(evidence=summary),dict(cumulative_evidence=summary)])
        for row in ({},dict(evidence=dict(summary,matched=["observed"])),
                    dict(reader="paged",evidence=summary),
                    dict(cumulative_evidence=dict(summary,current=4)),
                    dict(evidence=summary,stale_after_expiry_ms={})):
            with self.assertRaises(ValueError):
                proof_identity([row])

    def test_cells_alone_cannot_prove_overflow_or_lost_notices(self):
        from verify_results import recording_witness
        stages = dict(stalled=dict(overflow=1, transfer=70),resumed=dict(subscribe=1),
                      repair=dict(inventory=1,publish=1,target=1))
        writer = dict(witness=stages,reads=dict(overflow=1))
        recording_witness(writer)
        for stage, change in (("stalled",dict(overflow=0)),("resumed",dict(subscribe=0)),
                              ("repair",dict(notice=1)),("repair",dict(target=0))):
            invalid = stages | {stage:stages[stage] | change}
            with self.assertRaises(ValueError):
                recording_witness(writer | {"witness":invalid})

    @staticmethod
    def transport():
        return dict(size=500, reader="session", rtt_ms=80, down_KiB_s=512, up_KiB_s=128,
                    mode="direct", echo_ms=dict(n=1000,p95=130), opening_ms=2100, idle_s=60,
                    idle_wire_bytes=dict(up=1,down=12287), active_wire_bytes_s=dict(up=1,down=12287),
                    opening_wire_bytes=dict(up=1,down=32767), missed_inputs=0, dropped_frames=0,
                    timeouts=0)

    def test_ssh_still_fails_when_a_later_edit_confirms_a_skipped_prefix(self):
        from ssh import Edits
        edits = Edits()
        for i in range(1000):
            edits.key(i/20)
            if i in (514,559):
                continue
            prefix = edits.prefixes[-1]
            edits.observe(prefix,i/20+.08,"▌"+prefix)
        result = edits.summary()
        self.assertEqual(result["dropped_frames"], 2)
        self.assertEqual(result["missed_inputs"], 1)
        self.assertEqual(result["echo_ms"]["max"],"Infinity")
        self.assertTrue(result["skipped"][0]["confirmed_input"])
        self.assertEqual(result["skipped"][0]["cursors"],2)
        row = dict(self.transport(),**result)
        self.assertCountEqual([e["metric"] for e in transport_misses(row)["misses"]],
                              ["missed_inputs", "dropped_frames"])
        result["echo_samples_ms"][514]=80
        with self.assertRaises(ValueError):
            transport_misses(row)

    def test_ssh_does_not_relabel_an_old_prefix_as_a_new_echo(self):
        from ssh import Edits
        edits = Edits()
        edits.key(0)
        with self.assertRaises(TimeoutError):
            edits.observe(edits.prefixes[0],2.01,"▌")
        self.assertEqual(edits.summary()["timeouts"],1)

    def test_recording_needs_two_confirmations_not_a_repeated_title_or_caption(self):
        from check_panes import two_titles, both_state, marked, drafts
        now = "Demo Read only Current\n"
        current = now+"Winter · Cut 3\n"
        self.assertTrue(two_titles(current,current,3))
        self.assertFalse(two_titles(current*2,now+"Winter · Cut 2",3))
        self.assertFalse(two_titles(current,"Stale 12:00:00Z\n"+current,3))
        self.assertFalse(both_state("Historical 12:00:00Z","Historical","Historical"))
        left = "›✓ Archive 12 · Cut 1 Keep this for Friday.▌"
        right = "›✓ Archive 5 · Cut 1 Check the other film▌?"
        self.assertTrue(marked(left,right) and drafts(left,right,"."))
        self.assertFalse(marked(right,left))
        self.assertFalse(drafts(left+right,"","."))
        self.assertFalse(drafts(left,right.replace("▌?","?▌"),"."))

    def test_recording_requires_actual_shell_output_in_each_pane(self):
        from check_panes import panes, restored
        from take import Terminal
        screen = Terminal(97,15)
        cmd = "stty -a | grep -o ' icanon| echo '"
        self.assertFalse(restored(cmd))
        screen.feed((cmd+"\r\n icanon\r\n echo \x1b[15;50H icanon echo ").encode())
        left, right = panes(screen)
        self.assertTrue(restored(left))
        self.assertFalse(restored(right))
        self.assertNotIn("echo",right)
        screen.feed(b"\x1b[2;50H icanon\x1b[3;50H echo ")
        self.assertTrue(all(map(restored,panes(screen))))

    def test_launcher_costs_retain_all_variants_and_both_pressure_conditions(self):
        from verify_results import launcher_trials
        from benchmark import quantiles
        from launch_cost import VARIANTS
        sample = dict(armed=4,echo=30,private_KiB=43286,run_ms=22,runnable_wait_ms=2,
                      physical_read_bytes=0,minor_faults=4000,major_faults=0)
        rows = [dict(competitors=n,cpus=[0,1,2,3],trials={key:[sample]*60 for key in VARIANTS},
                     measurements={key:{k:quantiles([v]*60) for k,v in sample.items()} for key in VARIANTS})
                for n in (0,4)]
        launcher_trials(rows)
        for truncated in [rows[1:],rows[::-1]]:
            with self.assertRaises(ValueError):
                launcher_trials(truncated)
        rows[1]["trials"]["standalone"].pop()
        with self.assertRaises(ValueError):
            launcher_trials(rows)

    def test_peer_timestamps_separate_queued_input_from_a_delayed_observer(self):
        from ssh_pressure import boundary
        sent = [0,50000,100000]
        trace = [[40001,1],[41000,-4],[141000,2],[142000,-32]]
        result = boundary(sent,trace)
        self.assertEqual(result["input_writes"],2)
        self.assertEqual(result["output_bytes"],36)
        self.assertEqual(result["clustered_edits"],[3])
        self.assertEqual(result["driver_to_peer_ms"]["max"],91)
        self.assertEqual(result["peer_interval_ms"]["p50"],0)
        for broken in (trace[1:],trace[::-1],trace+[[150000,1]],[[1,3],[2,-9]],[[150000,3]]):
            with self.assertRaises(ValueError):
                boundary(sent,broken)

    def test_peer_capture_excludes_opening_and_ctrl_d(self):
        from ssh import Edits
        from ssh_pressure import capture
        edits = Edits()
        edits.key(1.)
        edits.key(1.05)
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder/"peer.times").write_text(".95 1\n1.04 1\n1.05 -9\n1.09 1\n1.1 -9\n1.36 1\n")
            result = capture(folder,edits,1.15)
        self.assertEqual(result["sent_us"],[0,50000])
        self.assertEqual(result["peer_us_bytes"],[[40000,1],[50000,-9],[90000,1],[100000,-9]])

    def test_peer_control_requires_all_links_and_keeps_failures(self):
        from ssh_pressure import score, boundary
        sent = list(range(0,50_000_000,50_000))
        times = [[t+40000,1] for t in sent]+[[50_000_000,-40]]
        row = dict(self.transport(),size=5000, reader="companion",competitors=0,cpus=list(range(4)),
                   delta=dict(cpu_some_us=30,memory_full_us=0),reads=dict(inventory=60),
                   cumulative_evidence=dict(current=8),sent_us=sent,peer_us_bytes=times,
                   boundary=boundary(sent,times),skipped=[],echo_samples_ms=[100]*1000,
                   echo_ms=dict(n=1000,p50=100,p95=100,p99=100,max=100))
        sample = [dict(row,mode=mode,rtt_ms=rtt,down_KiB_s=down,up_KiB_s=up)
                  for rtt,down,up in [(80,512,128),(160,64,64)] for mode in ("direct","tmux")]
        cases = {"first":[{},*sample,{}]}
        self.assertEqual(score(cases,0)[0],"PASS")
        self.assertEqual(score(cases,4)[0],"UNTESTED")
        cases["another"] = [{},dict(row,opening_ms=2200),{}]
        self.assertEqual(score(cases,0)[0],"FAIL")
        cases["another"][1]["boundary"] = {}
        with self.assertRaises(ValueError):
            score(cases,0)

    def test_both_ssh_directions_and_lost_paints(self):
        row = self.transport()
        self.assertFalse(transport_misses(row)["misses"])
        self.assertEqual(transport_misses(dict(row,opening_ms=450))["misses"][0]["metric"],
                         "early_handoffs")
        row.update(dropped_frames=1, idle_s=59, echo_ms=dict(n=999,p95=131))
        row["active_wire_bytes_s"]["up"] += 1
        row["opening_wire_bytes"]["up"] += 1
        self.assertEqual(len(transport_misses(row)["misses"]), 7)
        row.update(rtt_ms=160)
        with self.assertRaises(ValueError):
            transport_misses(row)
        row.update(up_KiB_s=64, down_KiB_s=64, echo_ms=dict(n=1000,p95=301))
        self.assertIn("remote_echo_p95_ms", [e["metric"] for e in transport_misses(row)["misses"]])

    def test_opening_requires_every_prefix_and_visible_deadline(self):
        ms = dict(n=30,p95=50,max=100)
        row = dict(size=500, reader="companion", input_armed_ms=ms, first_echo_ms=ms,
                   key_to_paint_ms=dict(n=1200,p95=16), gap_ms=ms,
                   skipped_prefixes=0, missed_inputs=0, timeouts=0)
        art = dict(opening=dict(socket_ms=ms,visible_ms=dict(n=30,p95=1980,max=2099),
                                samples=[[50,1980]]*30))
        self.assertFalse(presentation_misses(row,art)["misses"])
        art["opening"]["visible_ms"]["max"] = 2101
        row["skipped_prefixes"] = 1
        self.assertEqual(len(presentation_misses(row,art)["misses"]), 2)
        art["opening"]["samples"][0] = [50,450]
        self.assertEqual(presentation_misses(row,art)["misses"][-1]["metric"], "early_handoffs")
        art["opening"]["samples"].pop()
        with self.assertRaises(ValueError):
            presentation_misses(row,art)

    def test_interactions_require_every_row_and_live_sample(self):
        ms = dict(n=1000,p95=3,max=8)
        row = dict(size=5000, rows=5001, reader="session",
                   navigation=dict(move_ms=ms, mark_ms=ms, first_detail_ms=ms, filter_ms=ms),
                   stress=dict(echo_ms=ms,sample_all_active_ms=ms,reconnect_ms=ms,
                               gap_ms=ms,missed_inputs=0,missed_active_samples=0,stalled_catchup_ms=3))
        self.assertFalse(interaction_misses(row)["misses"])
        row.update(rows=5000)
        row["stress"].update(sample_all_active_ms=dict(n=399,p95=1),missed_active_samples=1)
        self.assertEqual(len(interaction_misses(row)["misses"]), 3)
        row["navigation"].update(first_detail_ms=dict(n=100,p95=201),filter_ms=dict(n=99,p95=200))
        self.assertCountEqual([e["metric"] for e in interaction_misses(row)["misses"]],
                              ["rows", "first_detail_p95_ms", "filter", "all_live", "missed_active_samples"])

    def test_recovery_uses_real_counts(self):
        run = dict(size=500, reader="session", timeouts=0, missed_inputs=0,
                   socket_ms=dict(n=100,p95=1), ms={k:dict(n=100,p95=1)
                       for k in ("restart", "reconnect", "warm", "missed_single")})
        self.assertFalse(recovery_misses(run)["misses"])
        run["ms"]["warm"]["n"] = 99
        run["ms"]["restart"]["p95"] = float("inf")
        run["ms"]["missed_single"]["p95"] = 1001
        run["missed_inputs"] = 1
        run["timeouts"] = 2
        self.assertEqual(len(recovery_misses(run)["misses"]), 5)

    def test_proc_only_is_unqualified(self):
        run = dict(size=5000, reader="paged", seconds=1801, viewers=0, scopes=[],
                   sampled_private_peak_KiB=[100], private_growth_KiB=[0], cpu_percent=[14])
        result = idle_misses(run)
        self.assertEqual(result["untested"], ["separate_cgroup_cpu"])
        self.assertEqual(result["misses"][0]["limit"], 10)
        run["scopes"] = [dict(cpu_percent=3)]
        self.assertFalse(idle_misses(run)["untested"])

    def test_partial_guest_fails(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/"guest"
            rows = [dict(guest_offset_ms=1), dict(storage="9p",cpus=4,swap=False),
                    dict(size=500,reader="session",comparison={})]
            path.write_text("\n".join(map(json.dumps,rows)))
            with self.assertRaises(ValueError):
                check_file(path)

    def test_no_idle_concealment(self):
        row = dict(size=500,reader="session",viewers=1,seconds=1800,
                   scopes=[dict(cpu_percent=5),dict(cpu_percent=.5)],
                   samples_not_current=[0],idle_bytes=[12*1024*30],
                   sampled_private_peak_KiB=[512*1024,48*1024],
                   private_growth_KiB=[32*1024,5*1024])
        self.assertFalse(idle_misses(row)["misses"])
        row.update(samples_not_current=[1], idle_bytes=[12*1024*30+1])
        row["private_growth_KiB"][0] += 1
        self.assertEqual(len(idle_misses(row)["misses"]),3)
        row.update(evidence=dict(current=30, confirmed=0, age_ms=dict(n=30,max=50)))
        with self.assertRaises(ValueError):
            check_rows([row])

    def test_expired_source_requires_paint_and_strict_recovery(self):
        row = dict(size=500,reader="companion",samples=[[1,50,60]]*100,
                   stale_after_expiry_ms=dict(n=100,max=1),
                   strict_recovery_ms=dict(n=100,p95=60),
                   recovery_cells_ms=dict(n=100,p95=50))
        self.assertFalse(outage_misses(row)["misses"])
        row["stale_after_expiry_ms"]["max"] = -25
        row["samples"] = [[-25,50,60]]*100
        self.assertFalse(outage_misses(row)["misses"])
        row["samples"][0] = [-50,50,60]
        self.assertEqual(outage_misses(row)["misses"][0]["metric"], "premature_stale_ms")
        row["samples"] = [[1,50,60]]*100
        row["stale_after_expiry_ms"]["max"] = 17
        row["strict_recovery_ms"]["p95"] = 2001
        self.assertEqual(len(outage_misses(row)["misses"]),2)
        row.update(reader="paged",fault="missing launcher")
        row["stale_after_expiry_ms"]["max"] = -150
        self.assertEqual(len(outage_misses(row)["misses"]),1)
        row["samples"] = row["samples"][:-1]
        with self.assertRaises(ValueError):
            outage_misses(row)

    def test_parked_drafts_use_wall_time_and_both_endpoints(self):
        row = dict(size=5000,reader="session",returns=[],paths={})
        for delay in (90,600):
            row["returns"].extend(dict(parked_s=delay,restart=delay==600) for _ in range(100))
            row["paths"][str(delay)] = dict(selection_ms=dict(n=100,p95=1),draft_ms=dict(n=100,p95=1))
        self.assertFalse(return_misses(row)["misses"])
        row["returns"][-1]["parked_s"] = 599.99
        row["paths"]["600"]["draft_ms"]["p95"] = 4001
        self.assertEqual(len(return_misses(row)["misses"]),2)
        row["paths"]["90"]["selection_ms"]["n"] = 99
        with self.assertRaises(ValueError):
            return_misses(row)


class RelayAccounting(unittest.TestCase):
    def test_relay_records_only_excess_delay_and_never_payloads(self):
        from unittest.mock import patch
        from ssh import RelayTiming
        with tempfile.TemporaryDirectory() as folder, patch.object(
                 RelayTiming, "sample",side_effect=[(0,0,0,0,0,0,0),
                                                   (1.004,0,1,0,0,0,0),
                                                   (1.36,.004,2,1,1,2,3)]):
            timer=RelayTiming(Path(folder))
            timer.note("select",1)
            timer.note("log-forward")
            timer.close()
            event=json.loads((Path(folder)/"relay-stalls.jsonl").read_text())
            self.assertEqual(event["stage"],"log-forward")
            self.assertAlmostEqual(event.pop("seconds"),.356)
            self.assertEqual(event,dict(start=1.004,stage="log-forward",cpu=.004,
                                        budget=0,voluntary=1,involuntary=1,
                                        major_faults=1,reads=2,writes=3))


if __name__ == "__main__":
    unittest.main()
