import unittest
from unittest.mock import patch

import workflows


class WorkflowTest(unittest.TestCase):
    def test_oracles_require_effects_and_preserve_unrelated_settings(self):
        for task, (_, effects) in workflows.TASKS.items():
            with self.subTest(task=task):
                target = {**workflows.INITIAL, **effects}
                with patch.object(workflows, "state", return_value=target):
                    self.assertTrue(workflows.passed(None, task))
                for key in effects:
                    incomplete = target.copy()
                    if key in workflows.INITIAL:
                        incomplete[key] = workflows.INITIAL[key]
                    else:
                        del incomplete[key]
                    with patch.object(workflows, "state", return_value=incomplete):
                        self.assertFalse(workflows.passed(None, task))
                with patch.object(workflows, "state", return_value={**target, "name": "unintended edit"}):
                    self.assertFalse(workflows.passed(None, task))
