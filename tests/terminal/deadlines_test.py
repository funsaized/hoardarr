"""A late frame can confirm the original cut but cannot rescue a missed deadline."""
import contextlib
import io
import unittest
from unittest.mock import patch

import benchmark
from gates import deadline_ranks, interaction_misses, return_misses, timed_returns
from parallel import write_outcome


class LateFrames(unittest.TestCase):
    def test_slow_batch_retains_all_edits_and_the_initial_miss(self):
        self.assertEqual(write_outcome(50,49,48,51,1)["timeouts"],0)
        # An early paint without a timely acknowledgement is also a failure.
        self.assertEqual(write_outcome(50,49,48,66,1)["elapsed_ms"],"Infinity")
        slow=write_outcome(50,81,80,83,1)
        with self.assertRaisesRegex(ValueError,"durable"):
            write_outcome(50,79,80,83,1)
        ms=dict(n=1000,p95=2,max=6)
        stress=dict(echo_ms=dict(ms,n=1700),sample_all_active_ms=dict(ms,n=680),reconnect_ms=ms,
                    gap_ms=ms,missed_inputs=0,missed_active_samples=0,stalled_catchup_ms=10,
                    keys_offered=1700,burst=slow,burst_visible_by_ms=1000,timeouts=1)
        run=dict(reader="companion",size=5000,rows=5001,stress=stress,
                 navigation={k:ms for k in ("move_ms","mark_ms","filter_ms","first_detail_ms")})
        self.assertEqual([m["metric"] for m in interaction_misses(run)["misses"]],["timeouts"])
        stress.update(timeouts=0)
        with self.assertRaisesRegex(ValueError,"Unaccounted"):
            interaction_misses(run)

    def test_return_after_timeout_cannot_be_reclassified_as_success(self):
        paths={}
        rows=[]
        for seconds in (90,600):
            group=[dict(restart=seconds==600, parked_s=seconds, selection_ms=200,draft_ms=250,
                        deadline_ms=5000,timeout=False) for _ in range(100)]
            for row in group[:1 if seconds==90 else 6]:
                row.update(timeout=True,selection_ms=5100,draft_ms=5185)
            paths[str(seconds)]={k:benchmark.quantiles([row[k] for row in group])
                                 for k in ("selection_ms","draft_ms","parked_s")}
            rows.extend(group)
        result=dict(reader="companion",size=5000,returns=rows,paths=paths)
        report=return_misses(result)
        self.assertEqual([m["metric"] for m in report["misses"]],
                         ["90_timeouts","600_selection_p95_ms","600_draft_p95_ms","600_timeouts"])
        self.assertEqual(report["including_timeouts_ms"]["600"]["draft_ms"]["p95"],"Infinity")
        rows[0]["selection_ms"]=4000
        with self.assertRaisesRegex(ValueError,"Invalid return"):
            timed_returns(result)

    def test_late_checkpoint_preserves_launch_and_original_deadline(self):
        class Cache:
            def exists(self):
                return next(ready)
            def stat(self):
                return self
            st_size=301
        ready=iter([False,True])
        with patch.object(benchmark,"clock",side_effect=[1,1,3.125]),patch.object(benchmark.time,"sleep"):
            elapsed=benchmark.checkpoint_readiness(Cache())
        self.assertEqual(elapsed,2125)
        states=["cold","corrupt","restart","warm"]
        deadlines=[dict(kind="cold_checkpoint", trial=0, elapsed="Infinity", limit_ms=2000,
                        recovered_ms=elapsed),
                   dict(kind="corrupt",trial=0,elapsed="Infinity",limit_ms=60000,recovered_ms=64500)]
        run=dict(timeouts=2,writes_ms=dict(samples=[]),change_timeouts=[],launch_timeouts=deadlines,
                 checkpoint_wait_ms=dict(cold=[elapsed],corrupt=[10],restart=[0]),
                 ms={name:dict(n=1) for name in states},
                 launch_ms=dict(samples=[[state,42,64,t] for state,t in zip(states,[36880,64500,1200,60])]))
        result=deadline_ranks(run)
        self.assertEqual(result["cold"]["p95"],36880)
        self.assertEqual(result["cold_checkpoint"]["p95"],"Infinity")
        self.assertEqual(result["corrupt"]["p95"],"Infinity")
        with self.assertRaisesRegex(ValueError,"launch timeouts"):
            deadline_ranks(dict(run,timeouts=1,launch_timeouts=deadlines[:1]))

    def test_record_ack_and_eventual_paint_without_resubmission(self):
        class Stub:
            writes = 0
            after = False
            vt = None
            def text(self):
                return "Current Winter · Cut 201" if self.after else "Old"
            def update(self, **kwargs):
                self.writes += 1
                return 161.0
            def pump(self, delay):
                self.after = True
                return True
        stub=Stub()
        stub.vt=stub
        log=[]
        def clock():
            import threading
            if threading.current_thread() is not threading.main_thread():
                return 162.0
            return 163.0 if stub.after else 100.0
        with patch.object(benchmark,"clock",clock), contextlib.redirect_stderr(io.StringIO()):
            observed=benchmark.paint(stub,stub,"burst",201,deadlines=log)
        self.assertEqual(stub.writes,1)
        self.assertEqual(observed,(100.0,161.0,162.0,163.0))
        samples=[["burst",201,0,61000,62000,63000]]
        trial=dict(change_timeouts=log,timeouts=1,writes_ms=dict(samples=samples))
        self.assertEqual(deadline_ranks(trial)["burst"]["p95"],"Infinity")
        with self.assertRaisesRegex(ValueError,"Missing timeout"):
            deadline_ranks(dict(trial,change_timeouts=[],timeouts=0))
        log[0]["ack_ms"]-=1
        with self.assertRaisesRegex(ValueError,"timeline"):
            deadline_ranks(trial)

    def test_nearest_ranks_report_all_slow_changes(self):
        stamps=[]
        late=[]
        for i in range(100):
            delayed=i>=95
            stamps.append(["single",i,0,100,102,61000 if delayed else 105+i])
            if delayed:
                late.append(dict(kind="single",cut=i,elapsed="Infinity",limit_ms=60000,
                                 write_ms=100,ack_ms=102,recovered_ms=61000))
        ranks=deadline_ranks(dict(change_timeouts=late,timeouts=5,writes_ms=dict(samples=stamps)))
        self.assertEqual(ranks["single"],dict(n=100,timeouts=5,p50=54,p95=99,p99="Infinity",max="Infinity"))


if __name__=="__main__":
    unittest.main()
