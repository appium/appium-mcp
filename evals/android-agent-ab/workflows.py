"""Shared native workflow scenarios, initial-screen checks and external oracles."""
import json
from pathlib import Path
import subprocess
import time
import urllib.request
import xml.etree.ElementTree as ET

BUNDLE = "io.appium.mcp.workflow"
INITIAL = {"scrolled": "no", "route": "None", "name": "Guest", "cancelled": "no", "alerts": "off"}
TASKS = {
    "double": ("Double-tap Travel pass to mark it as a favorite.", {"favorite": "Travel pass"}),
    "search": ('Open City search, enter "Oslo" and select Oslo Central from the matching results.',
               {"query": "Oslo", "city": "Oslo Central"}),
    "pin": ("Open Routes and long-press Route 3 to pin it. Confirm without selecting a route.",
            {"pinned": "Route 3"}),
    "scroll": ("Open Routes and scroll down to select Route 28.", {"scrolled": "yes", "route": "Route 28"}),
    "edit": ('Open Profile, replace the display name with "Cedar Lab", save and confirm.', {"name": "Cedar Lab"}),
    "cancel": ("Enable Trip alerts in Notifications. Cancel the first Apply confirmation, "
               "then apply again and confirm.", {"alerts": "on", "cancelled": "yes"}),
}


def adb(args, *command):
    return subprocess.check_output(["adb", "-s", args.serial, "shell", *command], text=True, timeout=25).strip()


def state(args):
    if args.platform == "android":
        return json.loads(adb(args, "run-as", BUNDLE, "cat", "files/state.json"))
    container = subprocess.check_output(["xcrun", "simctl", "get_app_container", args.serial, BUNDLE, "data"],
                                        text=True, timeout=25).strip()
    return json.loads((Path(container) / "Documents/state.json").read_text())


def prepare(args):
    if args.platform == "android":
        adb(args, "wm", "dismiss-keyguard")
        adb(args, "am", "force-stop", BUNDLE)
        launch = adb(args, "am", "start", "-W", "-n", BUNDLE + "/.WorkflowActivity")
        if "Status: ok" not in launch:
            raise RuntimeError(launch)
    for _ in range(15):
        if args.platform == "ios":
            url = f"http://127.0.0.1:{args.wda_port}/source?format=xml"
            with urllib.request.urlopen(url, timeout=15) as response:
                xml = json.load(response)["value"]
            labels = {el.get("label") for el in ET.fromstring(xml).iter()}
            foreground = {"Routes", "Profile", "Notifications"} <= labels
        else:
            activities = adb(args, "dumpsys", "activity", "activities")
            foreground = any(BUNDLE + "/.WorkflowActivity" in line and "ResumedActivity" in line
                             for line in activities.splitlines())
        if foreground and state(args) == INITIAL:
            return
        time.sleep(.3)
    raise RuntimeError("Workflow fixture did not reach its initial screen and state")


def passed(args, task):
    return state(args) == {**INITIAL, **TASKS[task][1]}
