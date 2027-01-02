"""Shared preflight and session setup for disposable Android emulators."""
import argparse
import re
import subprocess

URL = "http://127.0.0.1:4578"


def release_args(argv=None, *, reference=False):
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("old")
    parser.add_argument("new")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--offline", action="store_true")
    if reference:
        mode.add_argument("--reference", action="store_true")
    args = parser.parse_args(argv)
    if args.old == args.new:
        parser.error("Use two distinct emulators")
    return args


def shell(serial, *args):
    return subprocess.check_output(["adb", "-s", serial, "shell", *args], text=True).strip()


def verify_emulator(serial):
    if not __debug__ or not re.fullmatch(r"emulator-\d+", serial):
        raise ValueError("Use disposable emulators and enable assertions")
    assert shell(serial, "getprop", "ro.kernel.qemu") == "1"


def verify_release(serial, package, version, code):
    verify_emulator(serial)
    info = shell(serial, "dumpsys", "package", package)
    assert re.search(rf"(?m)^\s*versionName={re.escape(str(version))}$", info)
    assert re.search(rf"\bversionCode={code}\b", info)
    print(package, version, "build", shell(serial, "getprop", "ro.build.id"))


def session(serial, package, activity, **extra):
    from appium import webdriver
    from appium.options.android import UiAutomator2Options

    options = UiAutomator2Options().load_capabilities({
        "udid": serial, "appPackage": package, "appActivity": activity,
        "noReset": True, "forceAppLaunch": True, "newCommandTimeout": 240,
        "uiautomator2ServerLaunchTimeout": 60000,
        **extra,
    })
    return webdriver.Remote(URL, options=options)
