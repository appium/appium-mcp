import unittest
from operator import eq

from repository import decision, validate_edits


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

    def test_no_edit_requires_the_correct_diagnosis(self):
        for expected in ("behavior", "pass"):
            self.assertEqual(decision({"decision": expected, "edits": []}, expected), [])
            for wrong in ("repair", "uncertain", "pass" if expected == "behavior" else "behavior"):
                with self.assertRaisesRegex(ValueError, "decision"):
                    decision({"decision": wrong, "edits": []}, expected)
            with self.assertRaisesRegex(ValueError, "unwanted-edit"):
                decision({"decision": expected, "edits": [{"after": "weaken assertion"}]}, expected)
        for invalid in (None, [], {}, {"decision": "pass", "edits": None}):
            with self.assertRaisesRegex(ValueError, "format"):
                decision(invalid, "pass")
        with self.assertRaisesRegex(ValueError, "decision"):
            decision({"decision": "repair", "edits": []}, "repair")
