import io
import unittest
from contextlib import redirect_stdout

from repository import validate_edits
from wdio_project import CURRENT, OLD, STRATEGY, WRONG, check_lookup, switch_predicates


class WebdriverIORepairTest(unittest.TestCase):
    def setUp(self):
        template = "`${PREDICATE_SEARCH}:" + CURRENT + "`"
        self.original = {"spec": f"lookup({template}); assert(ok);", "helper": STRATEGY}
        self.broken = {"spec": self.original["spec"].replace(CURRENT, OLD), "helper": WRONG}
        self.spec = {"path": "spec", "before": OLD, "after": CURRENT}
        self.helper = {"path": "helper", "before": WRONG, "after": STRATEGY.replace("'", '"')}

    def validate(self, *edits):
        return validate_edits(self.original, self.broken, list(edits), check_lookup)

    def test_returns_the_actual_validated_source(self):
        repaired = self.validate(self.helper, self.spec)
        self.assertEqual(repaired["spec"], self.original["spec"])
        self.assertEqual(repaired["helper"], self.helper["after"])
        self.assertNotEqual(repaired, self.original)

    def test_rejects_before_execution_with_only_a_category(self):
        for reason, edit in [
            ("format", {"bad": "private"}),
            ("paths", dict(self.spec, path="../private")),
            ("match", dict(self.spec, before="private")),
            ("scope", dict(self.spec, before="assert(ok)", after="private()")),
            ("bounds", dict(self.spec, after="private\n")),
            ("syntax", dict(self.spec, after="${private()}")),
            ("value", dict(self.spec, after="private")),
        ]:
            output = io.StringIO()
            with self.subTest(reason=reason), redirect_stdout(output):
                with self.assertRaises(ValueError) as error:
                    self.validate(edit, self.helper)
                self.assertEqual(str(error.exception), reason)
                self.assertEqual(output.getvalue().splitlines()[-1], "Rejected " + reason)
                self.assertNotIn("private", output.getvalue())

    def test_switch_repairs_are_confined_to_the_expected_predicate(self):
        for setting in ("motion", "transparency"):
            current, old = switch_predicates(setting)
            source = "lookup(`${PREDICATE_SEARCH}:" + current + "`); assert(on)"
            self.assertTrue(check_lookup(source, source, current))
            self.assertFalse(check_lookup(source, source.replace(current, old), current))
            with self.assertRaisesRegex(ValueError, "scope"):
                check_lookup(source, source.replace("assert(on)", "assert(true)"), current)

    def test_only_allow_formatting_around_a_single_dollar_argument(self):
        current, _ = switch_predicates("motion")
        expr = "`${PREDICATE_SEARCH}:" + current + "`"
        source = f"await driver.$({expr}).getAttribute('value')"
        wrapped = source.replace(expr, f"\n  {expr},\n")
        self.assertTrue(check_lookup(source, wrapped, current))
        for extra in ("run()", ",", "/* hidden */", "other"):
            with self.assertRaises(ValueError):
                check_lookup(source, source.replace(expr, expr + ", " + extra), current)
        with self.assertRaises(ValueError):
            check_lookup(source, source.replace("Reduce Motion", "Reduce\nMotion"), current)
        with self.assertRaises(ValueError):
            check_lookup(STRATEGY, STRATEGY.replace("';", "',;"))
