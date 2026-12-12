import unittest
from report import summarize
from run import IOS_INITIAL, ios_passed, score_events


class MetricsTest(unittest.TestCase):
    def test_ios_oracle_checks_target_and_other_settings(self):
        for task, value in [("timeout", "2 minutes"), ("timezone", "off"), ("name", "Cedar Lab")]:
            target = {**IOS_INITIAL, task: value}
            self.assertTrue(ios_passed(task, target))
            self.assertFalse(ios_passed(task, IOS_INITIAL))
            self.assertFalse(ios_passed(task, dict(target, time="off")))

    def test_only_completed_appium_calls_count(self):
        call = {"type": "mcp_tool_call", "server": "appium", "tool": "appium_gesture"}
        usage = {"input_tokens": 200, "cached_input_tokens": 150, "output_tokens": 20}
        events = [{"type": "item.started", "item": call}, {"type": "item.completed", "item": call},
                  {"type": "turn.completed", "usage": usage}]
        self.assertEqual(score_events(events), (True, ["appium_gesture"], usage))
        events.insert(0, {"type": "item.completed", "item": {"type": "command_execution"}})
        self.assertFalse(score_events(events)[0])

    def test_failed_attempt_stays_in_rate_and_missing_usage_is_unknown(self):
        base = {"arm": "existing", "passed": True, "seconds": 8, "total_tokens": 50, "calls": ["appium_gesture"]}
        report = summarize([base, dict(base, passed=False, seconds=180, total_tokens=None)])["existing"]
        self.assertEqual(report["first_pass_rate"], 0.5)
        self.assertEqual(report["median_success_seconds"], 8)
        self.assertEqual(report["usage_available"], 1)
        self.assertIsNone(report["total_tokens"])

    def test_post_action_read_total_preserves_no_action_as_unknown(self):
        base = {"arm": "compact", "passed": True, "seconds": 8, "total_tokens": 50, "calls": [],
                "post_action_reads": []}
        reported = summarize([base, dict(base, post_action_reads=["appium_agent_snapshot"])])
        self.assertEqual(reported["compact"]["post_action_read_calls"], 1)
        self.assertIsNone(summarize([base, dict(base, post_action_reads=None)])["compact"]["post_action_read_calls"])
