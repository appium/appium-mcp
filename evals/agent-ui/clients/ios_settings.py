"""Generate and repair a two-step test on a disposable iOS simulator."""
import json
import subprocess
import sys
from contextlib import contextmanager

from appium import webdriver
from appium.options.ios import XCUITestOptions

from device_turn import generate_test
from generated import checked_function, reproduce_missing

URL = "http://127.0.0.1:4579"
GENERAL = "com.apple.settings.general"
STALE = "demo.stale.general"


def checked(source, selector):
    expected = f"""
def test_settings(driver):
    driver.find_element("accessibility id", {selector!r}).click()
    assert driver.find_element("accessibility id", "About").is_displayed()
"""
    return checked_function(source, expected, "test_settings")


@contextmanager
def opened(udid):
    options = XCUITestOptions().load_capabilities({
        "udid": udid, "bundleId": "com.apple.Preferences",
        "noReset": True, "forceAppLaunch": True, "newCommandTimeout": 240,
    })
    with webdriver.Remote(URL, options=options) as driver:
        driver.implicitly_wait(5)
        driver.find_element("accessibility id", GENERAL)
        yield driver


def evaluate(udid):
    listing = subprocess.check_output(["xcrun", "simctl", "list", "devices", "booted", "-j"])
    devices = json.loads(listing)["devices"]
    if not __debug__ or not any(d["udid"] == udid for group in devices.values() for d in group):
        raise ValueError("Use a booted disposable simulator and enable assertions")

    def generate(previous=None):
        with opened(udid) as driver:
            driver.implicitly_wait(0)
            return generate_test("ios-turn.mjs", driver.session_id, URL, previous)

    def run(test):
        with opened(udid) as driver:
            test(driver)

    source = generate()
    run(checked(source, GENERAL))
    print("Baseline passed")
    broken = source.replace(GENERAL, STALE)
    test = checked(broken, STALE)
    with opened(udid) as driver:
        reproduce_missing(driver, test, ("accessibility id", STALE), ("accessibility id", GENERAL))
    repaired = checked(generate(broken), GENERAL)
    print("Repair accepted")
    run(repaired)
    print("Repaired test passed")


if __name__ == "__main__":
    [udid] = sys.argv[1:]
    evaluate(udid)
