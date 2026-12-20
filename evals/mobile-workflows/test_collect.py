import json
import unittest

from collect import element_lookup_counts, gesture_observations, pin_hold_metrics, post_action_reads, requests_long_press


class PostActionReadsTest(unittest.TestCase):
    def test_gesture_snapshot_reuse(self):
        gesture = {"tool": "appium_gesture", "result": {"content": [
            {"text": "done"}, {"text": json.dumps({"snapshot": "s1", "rows": []})}]}}
        calls = [gesture, {"tool": "appium_agent_actions", "arguments": {"snapshot": "s1"}},
                 gesture, {"tool": "appium_agent_snapshot"}, {"tool": "appium_perform_actions", "result": None}]
        self.assertEqual(gesture_observations(calls), dict(gestures=3, inline_snapshots=2,
                                                          next_uses_snapshot=1, next_is_read=1))


    def test_scores_the_first_hold_observation_and_the_actual_backend_units(self):
        def action(kind, observation):
            return {"tool": "appium_agent_actions", "arguments": {"steps": [{"action": kind}]},
                    "result": {"content": [{"type": "text", "text": json.dumps(observation)}]}}
        log = ('Proxying [POST /wda/element/opaque/touchAndHold] to WDA with body: {"duration":0.8}\n'
               'Proxying [POST /appium/gestures/long_click] to UiAutomator2 with body: {"duration":2000}\n'
               '{"tool":"appium_agent_actions","durationMs":300,"isError":false}\n'
               '{"tool":"appium_agent_actions","durationMs":1420,"isError":false}')
        dialog = {"completed": 1, "text": ["Pin Route 3?"],
                  "updates": [[0, ["Button", "CONFIRM"]], [1, ["Button", "CANCEL"]]]}
        hold = action("long_press", dialog)
        metrics = pin_hold_metrics([action("tap", {}), hold], log)
        self.assertEqual(metrics, {"first_hold_dialog": True, "first_hold_ms": 1420,
                                   "dispatched_hold_ms": [800, 2000]})
        self.assertFalse(pin_hold_metrics([action("long_press", {"completed": 1}), hold], log)["first_hold_dialog"])
        self.assertIsNone(pin_hold_metrics([], log)["first_hold_dialog"])
        self.assertIsNone(pin_hold_metrics([dict(hold, result={"isError": True})], log)["first_hold_dialog"])
        self.assertIsNone(pin_hold_metrics([hold], log)["first_hold_ms"])

    def test_identifies_only_explicit_long_press_calls(self):
        self.assertTrue(requests_long_press({"tool": "appium_gesture", "arguments": {"action": "long_press"}}))
        self.assertTrue(requests_long_press({"tool": "appium_agent_actions", "arguments": {
            "steps": [{"action": "tap"}, {"action": "long_press", "ref": 0}]}}))
        self.assertFalse(requests_long_press({"tool": "appium_agent_actions", "arguments": {"steps": [{"action": "tap"}]}}))
        self.assertFalse(requests_long_press({"tool": "appium_find_element"}))

    def test_requires_a_mutation_and_counts_only_reads_after_the_last_one(self):
        snapshot = {"tool": "appium_agent_snapshot"}
        action = {"tool": "appium_agent_actions"}
        self.assertIsNone(post_action_reads([snapshot]))
        self.assertEqual(post_action_reads([action, snapshot, action]), [])
        self.assertEqual(post_action_reads([snapshot, action, {"tool": "appium_get_page_source"}, snapshot]),
                         ["appium_get_page_source", "appium_agent_snapshot"])

    def test_read_and_mutating_variants_of_shared_tools(self):
        calls = [{"tool": "appium_mobile_keyboard", "arguments": {"action": "hide"}},
                 {"tool": "appium_alert", "arguments": {"action": "get_text"}},
                 {"tool": "appium_alert", "arguments": {"action": "accept"}},
                 {"tool": "appium_mobile_keyboard", "arguments": {"action": "is_shown"}}]
        self.assertEqual(post_action_reads(calls), ["appium_mobile_keyboard"])

    def test_counts_transmitted_find_all_locators_once(self):
        def request(path, strategy):
            return f'Proxying [POST {path}] to [POST http://localhost/session/id{path}] with body: {{"using":"{strategy}"}}'
        log = "\n".join([request("/elements", "xpath"), request("/elements", "class chain"),
                         request("/element", "xpath"), request("/elements", "class chain"),
                         request("/elements", "id").replace('"using"', '"strategy"')])
        self.assertEqual(element_lookup_counts(log), {"xpath": 1, "class chain": 2, "id": 1})
