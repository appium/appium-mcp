"""Optional simulator isolation and XCTest diagnostics outside the agent timer."""
import json
import math
from pathlib import Path
import plistlib
import subprocess
import time


def options(parser, arms):
    wda = parser.add_mutually_exclusive_group()
    wda.add_argument("--wda-app", type=Path, help="Install the simulator runner .app once and launch without xcodebuild")
    wda.add_argument("--wda-build", type=Path, help="Alternative xcodebuild DerivedData directory")
    parser.add_argument("--arms", nargs="+", choices=arms, default=arms)
    parser.add_argument("--reboot-ios-before-attempt", action="store_true",
                        help="Restart only the supplied disposable simulator before every arm")
    parser.add_argument("--ios-timing", choices=["default", "idle", "cool", "short"], default="default",
                        help="Appium idle=1s, animation cool-off=0s, or both (short)")


def validate(parser, args):
    validate_runner(parser, args)
    if len(set(args.arms)) != len(args.arms):
        parser.error("Duplicate providers")
    if args.platform != "ios" and (args.reboot_ios_before_attempt or args.ios_timing != "default"):
        parser.error("Simulator timing options require iOS")


def prepare(args):
    if args.platform != "ios":
        return {}
    elapsed = 0
    if getattr(args, "reboot_ios_before_attempt", False):
        started = time.monotonic()
        devices = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "booted", "-j"]))
        if not any(d["udid"] == args.serial for runtime, group in devices["devices"].items()
                   if ".iOS-" in runtime for d in group):
            raise ValueError("Expected the exact UDID of a booted disposable iOS simulator")
        subprocess.run(["xcrun", "simctl", "shutdown", args.serial], check=True, timeout=90)
        subprocess.run(["xcrun", "simctl", "bootstatus", args.serial, "-b"],
                       stdout=subprocess.DEVNULL, check=True, timeout=180)
        elapsed = round(time.monotonic() - started, 3)
    return {"simulator_restart_seconds": elapsed}


def prepare_wda(args, arm):
    if args.platform != "ios" or arm in ("agent-device", "argent"):
        return {}
    if not getattr(args, "wda_app", None):
        return {"wda_mode": "xcodebuild"}
    # Install after boot. Replacing the runner just before shutdown can leave
    # SpringBoard referencing the previous application container on next boot.
    elapsed = 0
    if not getattr(args, "_wda_installed", False):
        started = time.monotonic()
        subprocess.run(["xcrun", "simctl", "install", args.serial, args.wda_app.resolve()],
                       check=True, timeout=90)
        args._wda_installed = True
        elapsed = round(time.monotonic() - started, 3)
    mode = "preinstalled-parallel" if getattr(args, "parallel_wda", False) else "preinstalled"
    return {"wda_mode": mode, "wda_install_seconds": elapsed}


def touch_timeouts(serial, since):
    # Query just this simulator. Do not keep device logs or turn unavailable logs into a zero.
    predicate = ('process == "testmanagerd" AND eventMessage CONTAINS "Timed out" '
                 'AND eventMessage CONTAINS "TouchEventsCompleted"')
    try:
        result = subprocess.run(["xcrun", "simctl", "spawn", serial, "log", "show", "--style", "ndjson",
                                 "--last", f"{max(1, math.ceil(time.monotonic() - since))}s", "--predicate", predicate],
                                capture_output=True, text=True, timeout=30, check=True)
        return sum("TouchEventsCompleted" in json.loads(line).get("eventMessage", "")
                   for line in result.stdout.splitlines() if line.strip())
    except (subprocess.SubprocessError, OSError, ValueError):
        return None


def validate_runner(parser, args):
    if args.wda_app:
        if args.platform != "ios":
            parser.error("--wda-app requires iOS")
        try:
            package = plistlib.loads((args.wda_app / "Info.plist").read_bytes())
        except (OSError, plistlib.InvalidFileException):
            parser.error("Expected the extracted WDA simulator .app")
        if (package.get("CFBundleIdentifier") != "com.facebook.WebDriverAgentRunner.xctrunner"
                or "iPhoneSimulator" not in package.get("CFBundleSupportedPlatforms", [])):
            parser.error("Expected the standard iPhoneSimulator WDA runner")
