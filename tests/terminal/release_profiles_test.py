"""Boundary checks for evidence collected over independent and shared fixture runs."""
import json
from pathlib import Path
import tempfile
import unittest
import uuid

from release_profiles import (additional, collect, completion, daemon, digest, installed, joined, pressure,
                              ranks, required, resumed_idle)


class ReleaseProfiles(unittest.TestCase):
    def test_coverage_distinguishes_interrupted_from_over_budget(self):
        prefix = ["devvm","companion",500]
        attempt = dict(file="first",key=[*prefix,"release"],status="FAIL",failed_phase="clients",
                       parts=[dict(name="read-only",status="PASS"),dict(name="clients",status="FAIL")])
        repeat = dict(file="second",key=[*prefix,"release"],status="FAIL",parts=attempt["parts"])
        coverage = completion([attempt])
        self.assertEqual(coverage["completed"],1)
        self.assertEqual(coverage["expected"],82)
        key = (*prefix,"clients")
        self.assertIn(key,coverage["missing"])
        measured = completion([attempt,repeat])
        self.assertNotIn(key,measured["missing"])
        row = next(r for r in measured["paths"] if r["key"]==key)
        self.assertEqual(row["completed"],["second"])
        self.assertEqual(row["interrupted"],["first"])

    def test_separate_active_repeat_requires_three_matching_idle_intervals(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            host=dict(calibration_ms=[[1,0]]*10,clock_samples=10,uncertainty_ms=1,
                      guest_offset_ms=0,host_load=[1,2,3])
            guest=dict(cpus=4,memory_KiB=3997760,storage="9p",kernel="guest",swap=False,
                       programs={"reader":"a"},load=[1,2,3])
            meta=dict(binaries={},kernel="guest",official_sha256="a",pinned=True,
                      reader="companion",seed=1473121,sha256="b",size=500,sources={},
                      starting_resources=1891,storage="DevVM durable 9p",writer_sha256="c",
                      comparison=dict(size=500,resources=1890,projectionSha256="d",oracle="9p"))
            path=root/"failed-suite"
            key=["devvm","companion",500]
            prior=dict(file=path.name,exit=1,key=key+["suite"],interrupted_trial="cold")
            rerun=dict(idle_from=path.name,key=key+["active_recovery"])
            def write(duration):
                rows = [host,guest,meta]+[dict(seconds=duration,viewers=n) for n in [0,1,4]]
                path.write_text("\n".join(map(json.dumps,[*rows,dict(failed="cold")])))
                prior["sha256"]=digest(path)
            def active(**changed):
                return resumed_idle(root,[prior],rerun,[host,guest],dict(meta,**changed))
            write(1800)
            self.assertEqual([r["viewers"] for r in active()],[0,1,4])
            with self.assertRaisesRegex(ValueError,"measurement"):
                active(writer_sha256="other")
            with self.assertRaisesRegex(ValueError,"catalog"):
                active(comparison=dict(meta["comparison"],projectionSha256="other"))
            # An external interruption leaves a raw prefix without the normal
            # structured failure. Never promote that run to a completed one.
            path.write_text(path.read_text().rsplit("\n",1)[0]+"\n")
            prior.pop("interrupted_trial")
            prior.update(sha256=digest(path),exit=-1,status="FAIL",failed_phase="suite",
                         elapsed="Infinity",partial_checks=[dict(viewers=n) for n in (0,1,4)])
            with self.assertRaisesRegex(ValueError,"interruption"):
                active()
            witness = root/"interruptions.json"
            witness.write_text(json.dumps(dict(files={
                path.name:dict(bytes=path.stat().st_size,sha256=prior["sha256"])
            })))
            prior["interruption"]=digest(witness)
            guest["memory_KiB"]-=8
            self.assertEqual([r["viewers"] for r in active()],[0,1,4])
            self.assertEqual(prior["status"], "FAIL")
            guest["memory_KiB"]-=1024
            with self.assertRaisesRegex(ValueError,"memory"):
                active()
            guest["memory_KiB"]+=1032
            witness.write_text("{}")
            with self.assertRaisesRegex(ValueError,"inventory"):
                active()
            prior.update(interrupted_trial="cold",exit=1)
            write(1799)
            with self.assertRaisesRegex(ValueError,"prerequisite"):
                active()

    def test_aborted_cold_or_corrupt_attempt_remains_a_gate_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            path=root/"attempt"
            path.write_text('{"failed":"corrupt","elapsed":"Infinity"}\n')
            entry=dict(key=["demo","session",5000,"suite"],file="attempt",
                       sha256=digest(path),exit=1)
            report=collect(root,[entry],{})
            attempt=report["attempts"][0]
            self.assertEqual(attempt["failed_gates"],["corrupt"])
            cells=next(r for r in report["measured_gates"] if r["gate"]=="corrupt")
            self.assertEqual(cells["failures"],["attempt"])
            self.assertEqual([(r["profile"],r["reader"],r["size"]) for r in
                              cells["by_profile"] if r["status"]=="FAIL"],[("demo","session",5000)])

    def test_separate_witnesses_do_not_inherit_a_pass(self):
        self.assertEqual((len(set(required())),len(set(additional()))),(54,28))
        self.assertFalse(set(required()) & set(additional()))
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            path=root/"attempt"
            path.write_text('process closed\n{"failed":"clients"}\n')
            entry=dict(key=["devvm","companion",500,"release"],file="attempt",
                       sha256=digest(path),exit=1)
            report=collect(root,[entry],{})
            self.assertEqual(report["attempts"][0]["elapsed"],"Infinity")
            self.assertEqual(report["attempts"][0]["failed_phase"],"read-only")
            self.assertEqual(sum(r["status"]=="FAIL" for r in report["additional_coverage"]),1)
            for row in report["coverage"]+report["measured_gates"]:
                self.assertEqual(row["status"],"UNTESTED")
            with self.assertRaisesRegex(ValueError,"duplicate"):
                collect(root,[entry,entry],{})
            path.write_text('{}\n')
            with self.assertRaisesRegex(ValueError,"changed"):
                collect(root,[entry],{})

    def test_shared_seed_requires_intermediate_oracles_and_write_counts(self):
        rows=[]
        def emit(phase,count,writers,oracle=False):
            rows.append(dict(phase=phase,size=500,start=1))
            rows.extend({} for _ in range(count))
            rows.append(dict(phase=phase,end=2,writer_commands=writers))
            if oracle:
                rows.append(dict(comparison_after=phase,oracle=phase if oracle is True else None))
        emit("read-only",1,0)
        emit("clients",7,1,True)
        emit("expiry",1,0)
        emit("returns",1,2,"end")
        def decode(data):
            return dict(joined(iter(data),dict(size=500,reader="session")))
        groups=decode(rows)
        self.assertEqual(groups["clients"][-1]["comparison_after"],"clients")
        self.assertEqual(groups["continuity"][-1]["comparison_after"],"returns")
        with self.assertRaisesRegex(ValueError,"oracle"):
            decode([r for r in rows if r.get("oracle")!="clients"])
        with self.assertRaisesRegex(ValueError,"Incomplete read-only"):
            decode(rows[:2]+[dict(rows[2],writer_commands=1)]+rows[3:])
        with self.assertRaisesRegex(ValueError,"extra phase"):
            decode(rows+[{}])
        with self.assertRaisesRegex(ValueError,"oracle"):
            decode(rows[:-1])

    def test_nearest_ranks_require_distinct_commands_and_durable_results(self):
        values=list(range(1,95))+[1501]*6
        samples=[dict(key=str(uuid.uuid4()),trial=i,ms=v,status_ms=1) for i,v in enumerate(values,1)]
        summary=dict(requested=100,complete=100,confirmation=ranks(values),lookup=ranks([1]*100))
        oracle=dict(writer_oracle=100,keys=100,messages=100)
        self.assertEqual(installed(samples,summary,oracle,500)["status"],"FAIL")
        self.assertEqual(installed(samples,summary,oracle,5000)["status"],"PASS")
        self.assertEqual(ranks(values[:94]+["Infinity"]*6)["95"],"Infinity")
        with self.assertRaisesRegex(ValueError,"Unverified effects"):
            installed(samples,summary,dict(oracle,messages=99),5000)
        with self.assertRaisesRegex(ValueError,"Bad confirmation"):
            installed(samples,dict(summary,confirmation=ranks([1]*100)),oracle,5000)
        samples[-1]["key"]=samples[0]["key"]
        with self.assertRaisesRegex(ValueError,"Unverified effects"):
            installed(samples,summary,oracle,5000)

    def test_real_daemon_and_sample_budgets_are_separate(self):
        samples=[dict(trial=i+1,seq=2*i+1,pct=51+i%40,launch_ns=6000000000*i+1,
                      before_ns=0,after_ns=4400000000,observed="1970-01-01T00:00:04.348Z",
                      notice_ns=6000000000*i+4400000001,painted_ns=6000000000*i+4500000001,
                      from_launch_ms=4500,from_sample_ms=152) for i in range(100)]
        summary=dict(requested=100,completed=100,from_launch_ms=ranks([4500]*100),
                     from_sample_ms=ranks([152]*100))
        self.assertEqual(daemon(samples,summary,500)["status"],"FAIL")
        self.assertEqual(daemon(samples,summary,5000)["status"],"PASS")
        samples[5]["from_sample_ms"]=52
        with self.assertRaisesRegex(ValueError,"sample clock"):
            daemon(samples,summary,5000)
        samples[5]["from_sample_ms"]=152
        samples[52]["seq"]=samples[51]["seq"]
        with self.assertRaisesRegex(ValueError,"timeline"):
            daemon(samples,summary,5000)

    def test_every_timeout_stays_in_its_reader_and_load_group(self):
        pins=dict(reader=dict(sha256="reader"),derivative=dict(sha256="control"))
        rows=[]
        for load in (0,4):
            for trial in range(30):
                readers=["session","companion"]
                for reader in (readers[::-1] if trial%2 else readers):
                    row=dict(competitors=load,trial=trial,reader=reader,size=5000,
                             armed_ms=9,echo_ms=33,pressure=dict(some=0),timeout=False,current_ms=10000)
                    if load==4 and reader=="companion":
                        row.update(timeout=True,current_ms="Infinity",recovery_ms=250)
                    rows.append({"pressure_trial":row})
        rows.append(dict(total=120,timeouts=30,comparison_after=None))
        result=pressure(dict(size=5000),rows,pins)
        self.assertEqual([g["status"] for g in result],["PASS","PASS","PASS","FAIL"])
        self.assertEqual(result[-1]["cold_ms"]["95"],"Infinity")
        self.assertEqual(result[-1]["after_pressure_ms"]["95"],250)
        with self.assertRaisesRegex(ValueError,"Unpaired"):
            pressure(dict(size=5000),rows[1:],pins)
        rows[-3]["pressure_trial"]["current_ms"]=250
        with self.assertRaisesRegex(ValueError,"Unaccounted"):
            pressure(dict(size=5000),rows,pins)


if __name__=="__main__":
    unittest.main()
