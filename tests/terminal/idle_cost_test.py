import tempfile
from pathlib import Path
from types import SimpleNamespace
import unittest

from idle import attribution, service_counters


class ServiceCost(unittest.TestCase):
    def test_reaped_reader_cpu_is_not_charged_to_the_parent_twice(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            process=root/"41"
            process.mkdir()
            (process/"comm").write_text("deno\n")
            (root/"stat").write_text("cpu  550 17 90 5500 19 2 45 40 25 50\n")
            (root/"pressure").mkdir()
            sample=SimpleNamespace(root=root)
            def read(t):
                (process/"stat").write_text(
                    "41 (name with ) in it) S 0 0 0 0 0 0 0 0 0 0 "
                    f"{20+10*t} {30+20*t} {500+50*t} {12+20*t} 0 0 0 0 77 0\n")
                (root/"cpu.stat").write_text(
                    f"usage_usec {1000000*t}\nuser_usec {600000*t}\nsystem_usec {400000*t}\n")
                (root/"pressure/io").write_text(f"some avg10=0.1 total={500000*t}\n")
                return service_counters(41,sample,root)
            a,b=read(2),read(3)
            self.assertEqual(a["start"],77)
            report=attribution(a,b,10,hz=100)
            self.assertAlmostEqual(report["parent_percent"],3)
            self.assertAlmostEqual(report["children_percent"],7)
            self.assertEqual(report["some_pressure_s"],dict(io=.5))
            self.assertEqual(report["steal_s"],0)
            with self.assertRaises(AssertionError):
                attribution(a,dict(b,start=12),10,hz=100)
            with self.assertRaises(AssertionError):
                attribution(b,a,10,hz=100)


if __name__=="__main__":unittest.main()
