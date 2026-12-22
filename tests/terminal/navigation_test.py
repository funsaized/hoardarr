"""A paged census can cross a normal lease renewal before cancel reaches the server."""
from io import BytesIO
import unittest

from faults import wire
from navigation import current_page


class PageReplies(unittest.TestCase):
    def setUp(self):
        self.previous = dict(kind="page", queryId="old", freshness="current",
                             observedAt="2026-01-01T12:00:00.000Z", revision="one", items=[])
        self.renewal = dict(self.previous, kind="delta", base="one",
                            observedAt="2026-01-01T12:00:10.000Z")
        self.page = dict(self.previous, queryId="new", items=[{"id": "row"}])

    def read(self, *packets):
        stream = BytesIO(b"".join(wire(**packet) for packet in packets))
        return current_page(stream, "new", self.previous)

    def test_same_revision_renewal_can_precede_requested_page(self):
        result = self.read(dict(kind="catalog"), self.renewal, dict(kind="heartbeat"), self.page)
        self.assertEqual(dict(self.page, v=2), result)

    def test_reject_unrelated_replies_or_changed_content(self):
        for change in (dict(queryId="third"), dict(kind="page"), dict(base="two"),
                       dict(revision="two"), dict(observedAt=self.previous["observedAt"]),
                       dict(freshness="stale"), dict(items=[{"id": "replaced"}])):
            with self.subTest(change=change), self.assertRaises(AssertionError):
                self.read(self.renewal | change, self.page)

    def test_repeated_renewal_must_advance(self):
        with self.assertRaises(AssertionError):
            self.read(self.renewal, self.renewal, self.page)

    def test_current_slot_must_respond_with_a_current_page(self):
        for change in (dict(kind="unavailable"), dict(kind="delta"), dict(freshness="stale")):
            with self.subTest(change=change), self.assertRaises(AssertionError):
                self.read(self.page | change, self.page)


if __name__ == "__main__":
    unittest.main()
