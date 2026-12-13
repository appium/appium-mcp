import unittest

from collect import element_lookup_counts, post_action_reads, requests_long_press


class PostActionReadsTest(unittest.TestCase):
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
