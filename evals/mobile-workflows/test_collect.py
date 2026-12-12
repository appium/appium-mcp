import unittest

from collect import post_action_reads


class PostActionReadsTest(unittest.TestCase):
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
