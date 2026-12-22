import tempfile
from pathlib import Path
import unittest

from docs_links import check


class DocumentationLinks(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.file = self.root / "README.md"
        (self.root / "other file.md").write_text("# 1. Use `CLI`!\n## Repeat\n## Repeat\n")

    def problems(self, text):
        self.file.write_text(text)
        return list(check(self.root, [self.file]))

    def test_cross_file_duplicate_unicode_and_local_fragments(self):
        self.assertEqual([], self.problems(
            "# Résumé\n[Home](#r%C3%A9sum%C3%A9) [Next](other%20file.md#repeat-1)\n"
            "[Guide](<other file.md#1-use-cli>) [Site](https://example.org/#no-check)"))

    def test_examples_do_not_supply_headings_or_trigger_errors(self):
        errors = self.problems("  ````md\n```\n# Absent\n  ````\n~~~\n[X](gone)\n~~~\n[Miss](#absent)")
        self.assertEqual(errors, ["README.md:8: #absent has no matching heading"])

    def test_missing_files_headings_and_escaping_paths_fail(self):
        errors = self.problems("[Missing](gone.md) [Wrong](other%20file.md#gone) ![Image](../image.png)")
        self.assertEqual(len(errors), 3)
        self.assertIn("has no target", errors[0])
        self.assertIn("has no matching heading", errors[1])
        self.assertIn("leaves the source tree", errors[2])
