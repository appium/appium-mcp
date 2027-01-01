import unittest
from unittest.mock import patch

from device_turn import generate_test


class DeviceTurnTest(unittest.TestCase):
    @patch("device_turn.subprocess.check_output", return_value='"source"')
    def test_passes_previous_source_as_one_argument_only_for_repair(self, execute):
        for previous in (None, 'def test(driver):\n    print("demo")'):
            result = generate_test("ios-turn.mjs", "session", "url", previous)
            self.assertEqual(result, "source")
            args = execute.call_args.args[0]
            self.assertEqual(args[1].name, "ios-turn.mjs")
            self.assertEqual(args[2:], ["session", "url"] + ([previous] if previous else []))
