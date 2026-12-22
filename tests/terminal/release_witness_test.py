"""The evidence reader must bind observations to the right rehearsal and PTY."""
import json
from hashlib import sha256
from pathlib import Path
import tempfile
import unittest
import uuid

from check_ssh_draft import cells
from release_journeys import ledger
from release_metrics import observed_changes, stress_gaps
from release_recovery import alternate, demo_path, digest, draft_transition, imported_copy, packed


class Witness(unittest.TestCase):
    def test_paint_gaps_keep_both_late_input_and_slow_echo(self):
        from benchmark import quantiles
        data = dict(keys_offered=4, edits_s_and_sample_ms=[
            [1., 1.01, 150.], [1.18, 1.19, None], [1.2, 1.32, 5.], [1.33, 1.34, None]],
            echo_ms=quantiles([10., 10., 120., 10.]), input_interval_ms=quantiles([180., 20., 130.]),
            gap_ms=quantiles([180., 130., 20.]), sample_all_active_ms=quantiles([150., 5.]))
        self.assertEqual(stress_gaps(data), dict(gaps_over_100ms=2, with_input_interval_over_100ms=1,
                         with_preceding_sample_over_100ms=1, with_echo_over_100ms=1))
        data["edits_s_and_sample_ms"][0][2] = 1.
        with self.assertRaisesRegex(ValueError, "Changed stress"):
            stress_gaps(data)
        data["edits_s_and_sample_ms"].pop()
        with self.assertRaisesRegex(ValueError, "Incomplete edit"):
            stress_gaps(data)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.parent = Path(tmp.name)

    def test_native_verifications_must_belong_to_a_distinct_generation(self):
        (self.parent / "logs").mkdir()
        source = self.parent / "before7"
        source.mkdir()
        origin = "/var/tmp/qa-mapping-abc12345"
        records = [dict(group="library-file", key="verified", value=dict(sha256="a"*64))]
        checksum = digest(["test", records])
        (source / "export.json").write_text(json.dumps(
            dict(installation="test", records=records, digest=checksum)))
        report = dict(passed=True, generation=origin+"/alternate", digest=checksum,
                      groups={"library-file": 1}, filesWithContentHashes=1, records=1)

        def check(imported, verified):
            rows = [dict(records=1, digest=checksum, export=origin+"/export"), imported, verified]
            (self.parent / "logs/before7").write_text(origin+"\n"+"\n".join(map(json.dumps, rows)))
            return alternate(self.parent, "before7")

        self.assertEqual(check(report, report)["files"], 1)
        for patch in (dict(generation=origin+"/export"), dict(digest="b"*64), dict(passed=False),
                      dict(groups={"staging-file": 1}), dict(filesWithContentHashes=0)):
            with self.subTest(patch=patch):
                changed = report | patch
                with self.assertRaises(ValueError):
                    check(changed, changed)
                with self.assertRaises(ValueError):
                    check(changed, report)

    def test_report_separates_writer_duration_and_post_commit_recovery(self):
        # The second update missed its deadline even though the resulting
        # cells appeared 100 ms after the final commit, before the command exited.
        raw = [["single", 1, 0, 10, 15, 30, 29], ["burst", 2, 50, 70050, 70180, 70150, 70149]]
        fields = "kind cut start last_resource ack current_cells pty_read".split()
        trace = [["single", 1, 5, 19, 20, 0], ["burst", 2, None, 99, 100, 0]]
        ms = {k: dict(n=1, p50=v, p95=v, p99=v, max=v) for k,v in (("single",20),("burst",100))}
        row = dict(ms=ms, writes_ms=dict(fields=fields, samples=raw),
                   propagation_ms=dict(fields="kind cut notice pty_read cells clock_delta_ms".split(),
                                       samples=trace))
        metrics = dict(observed_changes(row))
        self.assertEqual(metrics["burst.start_to_commit_ms"]["p95"], 70000)
        self.assertEqual(metrics["burst.start_to_cells_ms"]["p95"], 70100)
        self.assertEqual(metrics["burst.commit_to_cells_ms"]["p95"], 100)
        self.assertEqual(metrics["burst.commit_to_ack_ms"]["p95"], 130)
        self.assertNotIn("burst.commit_to_notice_ms", metrics)
        trace[1][4] = 99
        with self.assertRaisesRegex(ValueError, "timestamps disagree"):
            list(observed_changes(row))

    def test_replay_history_preserves_failures_and_requires_matching_finishes(self):
        lines = ["pause start 11:00:00", "pause FAIL 11:00:01",
                 "pause start 11:01:00", "pause PASS 11:01:01"]
        self.assertEqual(ledger(lines, ["pause"]), {"pause": ["FAIL", "PASS"]})
        for invalid in (lines[:-1], lines[1:], lines + lines[-1:], [lines[0]] + lines):
            with self.assertRaises(ValueError):
                ledger(invalid, ["pause"])
        with self.assertRaises(ValueError):
            ledger(lines, ["pause", "reserve"])

    def test_parked_draft_keeps_all_original_context(self):
        text = "Keep the original release"
        draft = dict(ids=["m-3"], value=text, pos=len(text), query="weekend")
        before = dict(binding="same", draft=draft)
        opened = dict(binding="same", draft=dict(draft, short=False))
        self.assertEqual(draft_transition(before, opened), {"short": False})
        for change in (dict(ids=[]), dict(query=""), dict(value=text+"!"), dict(pos=2),
                       dict(short=0), dict(second=True), dict(link=dict(subject="m-4"))):
            with self.assertRaises(ValueError):
                draft_transition(before, dict(opened, draft=dict(draft, **change)))
        with self.assertRaises(ValueError):
            draft_transition(before, dict(opened, binding="another"))

    def test_import_rehashes_both_sides_and_rejects_extra_objects(self):
        left, right = self.parent / "old", self.parent / "new"
        data = b"paused partial"
        sha = sha256(data).hexdigest()
        context = dict(generation="original")
        records = [dict(group="installation", key="mapping-v1", value=context),
                   dict(group="downloader-file", key="part", value=dict(blob=sha))]
        proof = digest(["local", records])
        export = dict(version=2, records=records, installation="local", digest=proof)
        handles = []
        for item in records:
            key = packed([item["group"], item["key"]])
            handle = str(uuid.uuid5(uuid.NAMESPACE_DNS, packed(["hoardarr", "local", key])))
            handles.append(dict(source=key, handle=handle, digest=digest(item["value"]), refs=[]))
        mapping = dict(format="mapping-v1", installation="local", context=context,
                       schemas=dict(library=2), handles=handles, exportDigest=proof, unresolved=[],
                       counts={item["group"]: 1 for item in records}, matchedDeliveries=0,
                       inverse={item["handle"]: item["source"] for item in handles})
        mapping["digest"] = digest(mapping)
        for base, filename in ((left, "export"), (right, "source")):
            (base / "objects").mkdir(parents=True)
            (base / "objects" / sha).write_bytes(data)
            (base / (filename + ".json")).write_text(json.dumps(export))
            (base / "mapping-v1.json").write_text(json.dumps(mapping))
        (right / "catalog.json").write_text(json.dumps(dict(crosswalk=handles)))
        self.assertEqual(imported_copy(left, right)["objects"], 1)
        for base in (left, right):
            file = base / "objects" / sha
            file.write_bytes(data[:-1])
            with self.assertRaisesRegex(ValueError, "Changed object"):
                imported_copy(left, right)
            file.write_bytes(data)
        (right / "objects/extra").write_bytes(data)
        with self.assertRaisesRegex(ValueError, "Unmatched object"):
            imported_copy(left, right)

    def test_relocated_independent_runs(self):
        (self.parent / "logs").mkdir()
        for n in ("7", "8"):
            name = n * 8
            source = self.parent / f"r.{name}/hoardarr-upgrade-abc123"
            (source / "mapping").mkdir(parents=True)
            (source / "mapping/mapping-v1.json").write_text("{}")
            (self.parent / f"logs/demo-archive{n}").write_text(
                f"/relocated/r.{name}\nDisposable upgrade /tmp/terminal-qa-{name}/{source.name}\n")
        for n in ("7", "8"):
            self.assertEqual(demo_path(self.parent, n).parent.name, "r." + n * 8)
        p = self.parent / "logs/demo-archive7"
        p.write_text(p.read_text().replace("qa-77777777", "qa-88888888"))
        with self.assertRaisesRegex(ValueError, "Mismatched demo"):
            demo_path(self.parent, "7")

    def test_reopened_draft_must_precede_extension_and_shell_exit(self):
        p = self.parent / "draft.cast"
        header = dict(version=3, term=dict(cols=80, rows=24, type="xterm-256color"))
        parts = ["Current Archive 2", "│› testing▌", "│› testingverified▌", "demo $ exit"]

        def check(frames):
            with p.open("w") as output:
                print(json.dumps(header), file=output)
                for frame in frames:
                    print(json.dumps([.03, "o", "\x1b[2J\x1b[H" + frame]), file=output)
            return cells(p, ["testing", "testingverified"])

        self.assertEqual(check(parts)["visible"], [7, 15])
        for i in range(len(parts)):
            with self.assertRaisesRegex(ValueError, "Incomplete launch"):
                check(parts[:i] + parts[i+1:])
        with self.assertRaisesRegex(ValueError, "Unexpected draft"):
            check([parts[0], "│› missing▌", *parts[2:]])
