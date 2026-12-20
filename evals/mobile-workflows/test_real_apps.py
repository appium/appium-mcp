from copy import deepcopy
import hashlib
import unittest

import immich_eval
from real_apps import Joplin, joplin_passed


class RealStateTest(unittest.TestCase):
    def test_joplin(self):
        initial = dict(notes={"a": ["4. Tips", "hash", 0, False, False, "Welcome!"],
                              "b": ["5. Joplin Privacy Policy", "other", 0, False, False, "Welcome!"]},
                       folders=["Welcome!"], tags=[], links=[])
        for task in Joplin.tasks:
            with self.subTest(task=task):
                self.assertFalse(joplin_passed(initial, initial, task))
                state = deepcopy(initial)
                match task:
                    case "notebook":
                        state["folders"].insert(0, "Travel plans")
                    case "note":
                        body = hashlib.sha256(b"Pack the blue jacket.").hexdigest()
                        state["notes"]["c"] = ["Oslo trip", body, 0, False, False, "Welcome!"]
                    case "rename":
                        state["notes"]["a"][0] = "Travel tips"
                    case "todo":
                        state["notes"]["a"][2] = 1
                    case "trash":
                        state["notes"]["b"][4] = True
                    case "tag":
                        state.update(tags=["travel"], links=[["a", "travel"]])
                self.assertTrue(joplin_passed(initial, state, task))
                state["notes"]["b"][1] = "modified"
                self.assertFalse(joplin_passed(initial, state, task))

    def test_immich(self):
        initial = dict(assets={str(i): [f"sample-{i}.png", "timeline", False, False, ""]
                               for i in range(1, 4)}, albums={"a": ["City walks", "", ["2"]]})
        for task in immich_eval.Immich.tasks:
            with self.subTest(task=task):
                self.assertFalse(immich_eval.passed(initial, initial, task))
                state = immich_eval.expected(initial, task)
                if task == "album":
                    state["albums"]["server-id"] = state["albums"].pop("new")
                self.assertTrue(immich_eval.passed(initial, state, task))
                state["assets"]["2"][3] = True
                self.assertFalse(immich_eval.passed(initial, state, task))
