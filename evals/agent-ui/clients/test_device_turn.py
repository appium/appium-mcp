import subprocess
import unittest
from unittest.mock import patch

from device_turn import generate_test


class DeviceTurnTest(unittest.TestCase):
    @patch("device_turn.subprocess.run", return_value=subprocess.CompletedProcess([], 0, '[]'))
    def test_checkout_passes_no_source_or_target_paths(self, execute):
        generate_test("project", "session", "url", checkout="/tree with spaces")
        self.assertEqual(execute.call_args.args[0][2:], ["project", "session", "url", "", "/tree with spaces"])

    @patch("device_turn.subprocess.run", return_value=subprocess.CompletedProcess([], 0, '"source"'))
    def test_passes_previous_source_as_one_argument_only_for_repair(self, execute):
        for previous in (None, 'def test(driver):\n    print("demo")'):
            result = generate_test("ios", "session", "url", previous)
            self.assertEqual(result, "source")
            args = execute.call_args.args[0]
            self.assertEqual(args[1].name, "device-turn.mjs")
            self.assertEqual(args[2:], ["ios", "session", "url"] + ([previous] if previous else []))

    @patch("device_turn.subprocess.run", return_value=subprocess.CompletedProcess([], 1))
    def test_failure_does_not_print_session_or_source(self, _):
        with self.assertRaises(RuntimeError) as error:
            generate_test("project", "private-session", "url", "private-source")
        self.assertNotIn("private", str(error.exception))

    @patch("device_turn.subprocess.run")
    def test_only_fixed_reasons_can_cross_the_process_boundary(self, execute):
        for reason, expected in (("discovery", "discovery"), ("private\nRejected target", "evidence")):
            execute.return_value = subprocess.CompletedProcess([], 2, reason)
            with self.assertRaisesRegex(ValueError, "^" + expected + "$"):
                generate_test("nativeClient", "session", "url")
