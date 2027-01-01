"""Exercise the same Settings workflow on two released simulator images."""
import plistlib
import subprocess
import sys
from pathlib import Path

from device_turn import generate_test
from generated import checked_function, reproduce_missing, settings_source
from ios_settings import GENERAL, URL, opened, require_simulator

OLD = '//XCUIElementTypeCell[@name="About"]'
NEW = "com.apple.settings.general.about"


def verify_build(udid, expected):
    name = require_simulator(udid)
    app = subprocess.check_output(
        ["xcrun", "simctl", "get_app_container", udid, "com.apple.Preferences", "app"], text=True
    )
    with (Path(app.strip()) / "Info.plist").open("rb") as stream:
        version = plistlib.load(stream)["CFBundleVersion"]
    if version != expected:
        raise ValueError(f"Expected Settings {expected}, got {version}")
    print("Settings", version)
    return name


def open_general(driver, selector):
    driver.find_element("accessibility id", GENERAL).click()
    driver.find_element("accessibility id", selector)


def evaluate(old, new):
    verify_build(old, "1353.5.5")
    verify_build(new, "2027.0.10.401")
    outcome = ("accessibility id", "Model Name")
    baseline = settings_source(("xpath", OLD), outcome)
    original = checked_function(baseline, baseline, "test_settings")
    with opened(old) as driver:
        open_general(driver, "About")
        original(driver)
    print("Baseline passed")
    with opened(new, 8110) as driver:
        open_general(driver, NEW)
        reproduce_missing(driver, original, ("xpath", OLD), ("accessibility id", NEW))
        proposal = generate_test("ios-release-turn.mjs", driver.session_id, URL, baseline)
    expected = settings_source(("accessibility id", NEW), outcome)
    repaired = checked_function(proposal, expected, "test_settings")
    with opened(new, 8110) as driver:
        open_general(driver, NEW)
        repaired(driver)
    print("Repaired test passed on iOS 27.0")


if __name__ == "__main__":
    old, new = sys.argv[1:]
    evaluate(old, new)
