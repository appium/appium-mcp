import unittest
from operator import eq

from repository import validate_edits


class ProjectRepairTest(unittest.TestCase):
    def test_only_accepts_the_complete_upstream_repair(self):
        original = {"spec": "current assert", "helper": "id"}
        broken = {"spec": "legacy assert", "helper": "old"}
        spec = {"path": "spec", "before": "legacy", "after": "current"}
        helper = {"path": "helper", "before": "old", "after": "id"}
        self.assertEqual(validate_edits(original, broken, [helper, spec], eq), original)
        for invalid in (
            None, [], [spec], [spec, helper, None],
            [spec, helper, dict(helper, path="../outside")],
            [helper, dict(spec, before="legacy assert")],
            [spec, dict(helper, before="missing")],
            [spec, dict(helper, after="id", extra=True)],
        ):
            with self.assertRaises(ValueError):
                validate_edits(original, broken, invalid, eq)
        with self.assertRaises(ValueError):
            validate_edits({"helper": "id id"}, {"helper": "old old"}, [helper], eq)

    def test_multiple_edits_in_one_file(self):
        edits = [{"path": "test", "before": old, "after": new}
                 for old, new in [("a", "x"), ("b", "y")]]
        self.assertEqual(validate_edits({"test": "xy"}, {"test": "ab"}, edits, eq), {"test": "xy"})
