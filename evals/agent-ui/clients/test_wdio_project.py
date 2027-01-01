import unittest

from wdio_project import validate_edits


class ProjectRepairTest(unittest.TestCase):
    def test_only_accepts_the_complete_upstream_repair(self):
        original = {"spec": "current assert", "helper": "id"}
        broken = {"spec": "legacy assert", "helper": "old"}
        edits = {"spec": {"before": "legacy", "after": "current"},
                 "helper": {"before": "old", "after": "id"}}
        self.assertEqual(validate_edits(original, broken, edits), original)
        for invalid in (
            {"spec": edits["spec"]},
            {**edits, "../outside": edits["helper"]},
            {**edits, "spec": {"before": "legacy assert", "after": "current"}},
            {**edits, "helper": {"before": "missing", "after": "id"}},
        ):
            with self.assertRaises(ValueError):
                validate_edits(original, broken, invalid)
        with self.assertRaises(ValueError):
            validate_edits({"spec": "a a"}, {"spec": "b b"}, {"spec": {"before": "b", "after": "a"}})
