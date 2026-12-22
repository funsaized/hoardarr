"""Storage changes must preserve the original review inputs, including failed rows."""
import hashlib
import json
import unittest

from release_comparison import index
from verify_results import APPROVED, HISTORICAL, measurement_bytes


class ArchivedInputs(unittest.TestCase):
    def test_original_json_and_comparison_cells(self):
        raw = measurement_bytes(APPROVED)
        self.assertEqual(hashlib.sha256(raw).hexdigest(),
                         "191e1ce52136652fd2de9cae1e9179f48a9741262657ae736e359aa3ae3f352c")
        report = json.loads(raw)
        self.assertEqual(hashlib.sha256(measurement_bytes(HISTORICAL)).hexdigest(),
                         report["previous"]["sha256"])
        cells = index(report)
        self.assertEqual(len(cells), 392)
        self.assertIn("FAIL", cells.values())
