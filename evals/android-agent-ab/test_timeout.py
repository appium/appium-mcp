from contextlib import nullcontext
import json
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import run


class TimeoutTest(unittest.TestCase):
    def test_timeout_during_event_keeps_completed_calls_and_failed_attempt(self):
        call = {"type": "item.completed", "item": {"type": "mcp_tool_call", "server": "appium", "tool": "tap"}}
        args = SimpleNamespace(platform="ios", serial="fixture", suite="workflows", port=1234,
                               timeout=1, model="mock")
        with tempfile.TemporaryDirectory() as tmp, patch("run.subprocess.Popen") as start, patch("run.os.killpg"):
            directory = Path(tmp) / "attempt"

            def launch(*args, stdout, **kwargs):
                stdout.write(json.dumps(call) + '\n{"type":')
                return start.return_value

            start.side_effect = launch
            start.return_value.wait.side_effect = [subprocess.TimeoutExpired("mock", 1), -9]
            start.return_value.returncode = -9
            row = run.attempt(args, "pin", "refs", 1, directory, start_server=lambda *_: nullcontext(),
                              prepare_workflow=lambda *_: None, task_prompt="task", verify=lambda *_: True)
            self.assertTrue(row["timed_out"])
            self.assertFalse(row["passed"])
            self.assertEqual(row["calls"], ["tap"])
            self.assertEqual(json.loads((directory / "events.jsonl").read_text()), call)
            self.assertEqual((directory / "events.partial").read_bytes(), b'{"type":')

    def test_only_incomplete_timeout_tail_is_discarded(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "events.jsonl"
            path.write_bytes(b'{}\n{"text":"\xe3')
            self.assertEqual(run.read_events(path, True), [{}])
            path.write_bytes(b'{"done":true}')
            self.assertEqual(run.read_events(path, True), [{"done": True}])
            path.write_bytes(b'{"broken":')
            with self.assertRaises(json.JSONDecodeError):
                run.read_events(path, False)
            path.write_bytes(b'{"broken":\n{}\n')
            with self.assertRaises(json.JSONDecodeError):
                run.read_events(path, True)
