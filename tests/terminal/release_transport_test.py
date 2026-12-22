"""Sequence, delivery and paint are different observations."""
import unittest

from release_transport import reconcile
from ssh_pressure import boundary


def example():
    counts = dict(up=600, down=600)
    sent = [i * 50000 for i in range(1000)]
    peer = [[t + dt, n] for t in sent for dt, n in ((40000, 1), (41000, -16))]
    return dict(size=500, reader="companion", mode="direct", rtt_ms=80,
                down_KiB_s=512, up_KiB_s=128, idle_s=60, opening_ms=2020,
                idle_wire_bytes=counts, active_wire_bytes_s=counts, opening_wire_bytes=counts,
                echo_samples_ms=[82] * 1000, echo_ms=dict(n=1000, p50=82, p95=82, p99=82, max=82),
                timeouts=0, skipped=[], dropped_frames=0, missed_inputs=0, matched_at_pty=1000,
                sent_us=sent, peer_us_bytes=peer, boundary=boundary(sent, peer))


class Transport(unittest.TestCase):
    def test_missing_frame_keeps_infinite_latency_after_proved_delivery(self):
        row = example()
        row["echo_samples_ms"][39] = row["echo_ms"]["max"] = "Infinity"
        row.update(dropped_frames=1, missed_inputs=1, skipped=[dict(edit=40, confirmed_input=False)])
        result = reconcile(row)
        self.assertEqual((result["pty"], result["paints"], result["timing_and_paint"]),
                         ("PASS", "FAIL", "FAIL"))
        self.assertEqual(result["visible"], 999)
        self.assertEqual(result["unconfirmed_across_clear"], 1)

    def test_count_is_not_sequence_evidence(self):
        row = example()
        self.assertEqual(reconcile(row)["pty"], "PASS")
        row["matched_at_pty"] = 999
        self.assertEqual(reconcile(row)["pty"], "FAIL")
        del row["matched_at_pty"]
        self.assertEqual(reconcile(row)["pty"], "UNTESTED")
        row["peer_us_bytes"][0][1] = 2
        with self.assertRaisesRegex(ValueError, "Unmatched"):
            reconcile(row)

    def test_interruption_is_never_a_delivered_trial(self):
        result = reconcile(dict(failed="ssh", elapsed="Infinity", mode="tmux", rtt_ms=160,
                                completed=dict(timeouts=1)))
        self.assertEqual(result["paints"], "FAIL")
        self.assertEqual(result["pty"], "UNTESTED")
        self.assertIsNone(result["sent"])


if __name__ == "__main__":
    unittest.main()
