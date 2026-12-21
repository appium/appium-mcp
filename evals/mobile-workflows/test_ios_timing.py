import argparse
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import subprocess
import time

import ios_timing


class TimingTests(unittest.TestCase):
    @patch("subprocess.run")
    @patch("subprocess.check_output")
    def test_isolation_is_opt_in_and_targeted(self, devices, run):
        args = SimpleNamespace(platform="ios", serial="dedicated")
        self.assertEqual(ios_timing.prepare(args), {"simulator_restart_seconds": 0})
        devices.assert_not_called()
        args.reboot_ios_before_attempt = True
        devices.return_value = '{"devices":{"sim.iOS-27":[{"udid":"other"}]}}'
        with self.assertRaises(ValueError):
            ios_timing.prepare(args)
        run.assert_not_called()
        devices.return_value = '{"devices":{"sim.iOS-27":[{"udid":"dedicated"}]}}'
        ios_timing.prepare(args)
        self.assertEqual([call.args[0] for call in run.call_args_list],
                         [["xcrun", "simctl", "shutdown", "dedicated"],
                          ["xcrun", "simctl", "bootstatus", "dedicated", "-b"]])

    @patch("subprocess.run")
    def test_diagnostics(self, run):
        run.return_value.stdout = '{"eventMessage":"Timed out waiting for TouchEventsCompleted"}\n{"finished":1}'
        self.assertEqual(ios_timing.touch_timeouts("dedicated", time.monotonic()), 1)
        self.assertEqual(run.call_args.args[0][:4], ["xcrun", "simctl", "spawn", "dedicated"])
        run.return_value.stdout = ''
        self.assertEqual(ios_timing.touch_timeouts("dedicated", time.monotonic()), 0)
        run.side_effect = subprocess.TimeoutExpired("log", 30)
        self.assertIsNone(ios_timing.touch_timeouts("dedicated", time.monotonic()))

    def test_defaults(self):
        parser = argparse.ArgumentParser()
        ios_timing.options(parser, ["focused", "argent"])
        args = parser.parse_args([])
        self.assertEqual(args.arms, ["focused", "argent"])
        self.assertFalse(args.reboot_ios_before_attempt)
        self.assertEqual(args.ios_timing, "default")

    @patch("subprocess.run")
    def test_runner_installed_once_only_for_ios_appium(self, run):
        from pathlib import Path
        args = SimpleNamespace(platform="ios", serial="dedicated", wda_app=Path("WDA.app"))
        for arm in ["argent", "agent-device"]:
            self.assertEqual(ios_timing.prepare_wda(args, arm), {})
        run.assert_not_called()
        self.assertEqual(ios_timing.prepare_wda(args, "focused")["wda_mode"], "preinstalled")
        self.assertEqual(ios_timing.prepare_wda(args, "refs")["wda_install_seconds"], 0)
        run.assert_called_once_with(["xcrun", "simctl", "install", "dedicated", args.wda_app.resolve()],
                                    check=True, timeout=90)

    @patch("subprocess.run", side_effect=subprocess.CalledProcessError(1, ["simctl"]))
    def test_failed_install_is_not_cached(self, run):
        from pathlib import Path
        args = SimpleNamespace(platform="ios", serial="dedicated", wda_app=Path("WDA.app"))
        with self.assertRaises(subprocess.CalledProcessError):
            ios_timing.prepare_wda(args, "focused")
        self.assertFalse(getattr(args, "_wda_installed", False))
