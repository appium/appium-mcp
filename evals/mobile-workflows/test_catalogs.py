import importlib
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

catalogs = importlib.import_module("compare-catalogs")


class CatalogTest(unittest.TestCase):
    def test_launch_requires_a_successful_create_followed_by_a_successful_activate(self):
        def call(tool, action, error=False):
            return {"type": "item.completed", "item": {"type": "mcp_tool_call", "tool": tool,
                    "arguments": {"action": action}, "result": {"isError": error}}}
        create = call("appium_session_management", "create")
        activate = call("appium_app_lifecycle", "activate")
        self.assertTrue(catalogs.created_and_activated([create, activate]))
        self.assertFalse(catalogs.created_and_activated([activate, create]))
        self.assertFalse(catalogs.created_and_activated([create, call("appium_app_lifecycle", "activate", True)]))
        self.assertFalse(catalogs.created_and_activated([call("appium_session_management", "create", True), activate]))
        self.assertFalse(catalogs.created_and_activated([create, {"type": "turn.completed"}]))

    def test_rejection_flag_can_be_enabled_and_cleared_without_resetting_ui_state(self):
        with TemporaryDirectory() as directory, patch.object(catalogs, "documents", return_value=Path(directory)):
            args = SimpleNamespace(platform="ios")
            path = Path(directory, "reject-pin")
            catalogs.set_rejection(args, True)
            self.assertTrue(path.exists())
            catalogs.set_rejection(args, False)
            catalogs.set_rejection(args, False)
            self.assertFalse(path.exists())
