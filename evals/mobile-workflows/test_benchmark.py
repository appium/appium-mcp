import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import benchmark
import provider_report


class ProviderTest(unittest.TestCase):
    def test_parallel_requires_disposable_runner(self):
        args = SimpleNamespace(platform="ios", wda_app=Path("wda.app"), reboot_ios_before_attempt=False)
        with self.assertRaises(ValueError), benchmark.parallel_wda(args, Path(".")):
            self.fail("Runner must not start")

    def test_parallel_cleanup_after_failure(self):
        args = SimpleNamespace(platform="ios", wda_app=Path("wda.app"), reboot_ios_before_attempt=True,
                               serial="dedicated", wda_port=19863)
        with TemporaryDirectory() as root, patch("socket.socket"), patch("subprocess.Popen") as launch, \
                patch("subprocess.run") as stop:
            launch.return_value.returncode = 0
            with self.assertRaises(RuntimeError), benchmark.parallel_wda(args, Path(root)):
                raise RuntimeError("startup failed")
            self.assertEqual(stop.call_args.args[0], ["xcrun", "simctl", "terminate", "dedicated",
                                                      "com.facebook.WebDriverAgentRunner.xctrunner"])

    def discover(self, arm, names):
        tools = [{"name": name, "inputSchema": {"type": "object"}} for name in names]
        with TemporaryDirectory() as path, patch("subprocess.check_output", return_value=json.dumps({"tools": tools})):
            metrics = benchmark.discover(arm, 12345, Path(path))
            self.assertEqual(json.loads((Path(path) / "tools.json").read_text()), tools)
            self.assertEqual(metrics["tool_count"], len(names))

    def test_fixed_catalogs(self):
        self.discover("refs", benchmark.REFS)
        self.discover("focused", benchmark.FOCUSED)
        for arm, names in [("refs", benchmark.FOCUSED), ("focused", benchmark.REFS),
                           ("existing", benchmark.FOCUSED), ("argent", {"snapshot"})]:
            with self.subTest(arm=arm), self.assertRaises(ValueError):
                self.discover(arm, names)

    def test_codex_status_and_scope_refusals(self):
        row = {"pair": 1, "task": "double", "arm": "argent", "catalog_sha256": "test"}
        call = {"type": "mcp_tool_call", "tool": "launch-app", "status": "failed",
                "result": {"content": [{"type": "text", "text": "Use UI tools on the active device session."}]}}
        with TemporaryDirectory() as path:
            directory = Path(path)
            (directory / "results.jsonl").write_text(json.dumps(row))
            attempt = directory / "1-double-argent"
            attempt.mkdir()
            (attempt / "events.jsonl").write_text(json.dumps({"type": "item.completed", "item": call}))
            (attempt / "stderr.log").touch()
            result, = provider_report.collect.collect(directory)
            self.assertEqual(result["failed_calls"], ["launch-app"])
            self.assertEqual(result["scope_refusals"], ["launch-app"])
            self.assertNotIn("proxy_requests", result)

    def test_counterbalance(self):
        arms = benchmark.ARMS
        for i, arm in enumerate(arms):
            forward = benchmark.run.arm_order(arms, 0, i)
            self.assertEqual(forward[0], arm)
            self.assertEqual(benchmark.run.arm_order(arms, 1, i), forward[::-1])

    def test_missing_usage_and_failure_remain_in_report(self):
        row = dict(platform="ios", task="double", arm="refs", passed=False, seconds=150,
                   calls=[], failed_calls=[], scope_refusals=[], total_tokens=None, startup_seconds=8, result_bytes=0,
                   rate_limited=False, tool_count=3, catalog_sha256="test")
        summary = provider_report.summarize([row, dict(row, passed=True, total_tokens=100)])["ios"]["refs"]
        self.assertEqual(summary["first_pass_rate"], .5)
        self.assertEqual(summary["failed_tasks"], ["double"])
        self.assertIsNone(summary["total_tokens"])

    def test_incomplete_timeout_coverage(self):
        row = dict(platform="ios", task="double", arm="focused", passed=True, seconds=20,
                   calls=[], failed_calls=[], scope_refusals=[], total_tokens=100, startup_seconds=8,
                   result_bytes=0, rate_limited=False, tool_count=13, catalog_sha256="test",
                   simulator_restart_seconds=6, touch_timeouts=2)
        stats = provider_report.summarize([row, dict(row, touch_timeouts=None)])["ios"]["focused"]
        self.assertEqual(stats["touch_timeout_logs"], 1)
        self.assertIsNone(stats["touch_timeouts"])
        self.assertEqual(stats["simulator_restart_seconds"], 12)
        self.assertEqual(stats["total_attempt_seconds"], 40)

    @patch("subprocess.run")
    @patch("subprocess.check_output", return_value=b"{}")
    def test_ios_device_cleanup_is_scoped_and_runs_after_bridge_error(self, launch, run):
        env = {"AGENT_DEVICE_STATE_DIR": "unrelated", "AGENT_DEVICE_SESSION": "test"}
        with self.assertRaisesRegex(RuntimeError, "bridge"):
            with benchmark.providers.agent_device_session("ad", env, "ios", ["open", "fixture"]) as (session, _):
                state = session["AGENT_DEVICE_STATE_DIR"]
                self.assertTrue(Path(state).is_dir())
                self.assertNotEqual(state, env["AGENT_DEVICE_STATE_DIR"])
                self.assertEqual(launch.call_args.kwargs["env"], session)
                raise RuntimeError("bridge")
        self.assertEqual([c.args[0] for c in run.call_args_list],
                         [["ad", "close"], ["ad", "daemon", "stop", "--clean", "--state-dir", state]])
        self.assertTrue(all(c.kwargs["env"] == session for c in run.call_args_list))
        self.assertFalse(Path(state).exists())
        self.assertEqual(env["AGENT_DEVICE_STATE_DIR"], "unrelated")

    @patch("subprocess.run")
    @patch("subprocess.check_output", return_value=b"{}")
    def test_cleanup_even_after_close_failure(self, launch, run):
        run.side_effect = [RuntimeError("close failed"), None]
        with self.assertRaisesRegex(RuntimeError, "close failed"):
            with benchmark.providers.agent_device_session("ad", {}, "ios", ["open"]) as (session, _):
                pass
        self.assertEqual(run.call_args.args[0],
                         ["ad", "daemon", "stop", "--clean", "--state-dir", session["AGENT_DEVICE_STATE_DIR"]])

    @patch("subprocess.run")
    @patch("subprocess.check_output", return_value=b"{}")
    def test_android_session_only_closes(self, launch, run):
        env = {"AGENT_DEVICE_STATE_DIR": "android"}
        with benchmark.providers.agent_device_session("ad", env, "android", ["open"]) as (session, _):
            self.assertEqual(session, env)
        self.assertEqual([call.args[0] for call in run.call_args_list], [["ad", "close"]])
