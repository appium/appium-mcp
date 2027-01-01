import subprocess
import unittest
from unittest.mock import patch

from device_turn import generate_test


class DeviceTurnTest(unittest.TestCase):
    @patch("device_turn.subprocess.run", return_value=subprocess.CompletedProcess([], 0, '"source"'))
    def test_passes_previous_source_as_one_argument_only_for_repair(self, execute):
        for previous in (None, 'def test(driver):\n    print("demo")'):
            result = generate_test("ios-turn.mjs", "session", "url", previous)
            self.assertEqual(result, "source")
            args = execute.call_args.args[0]
            self.assertEqual(args[1].name, "ios-turn.mjs")
            self.assertEqual(args[2:], ["session", "url"] + ([previous] if previous else []))

    @patch("device_turn.subprocess.run", return_value=subprocess.CompletedProcess([], 1))
    def test_failure_does_not_print_session_or_source(self, _):
        with self.assertRaises(RuntimeError) as error:
            generate_test("project-turn.mjs", "private-session", "url", "private-source")
        self.assertNotIn("private", str(error.exception))
