"""Generate and repair a two-step test on a disposable iOS simulator."""
import json
import subprocess
import sys
from contextlib import contextmanager

from appium import webdriver
from appium.options.ios import XCUITestOptions

from device_turn import generate_test
from generated import checked_function, reproduce_missing, settings_source

URL = "http://127.0.0.1:4579"
GENERAL = "com.apple.settings.general"
STALE = "demo.stale.general"


def checked(source, selector):
    expected = settings_source(("accessibility id", selector), ("accessibility id", "About"))
    return checked_function(source, expected, "test_settings")


def ios_session(udid, bundle, port=8100, **extra):
    options = XCUITestOptions().load_capabilities({
        "udid": udid, "wdaLocalPort": port, "bundleId": bundle,
        "noReset": True, "forceAppLaunch": True, "newCommandTimeout": 240,
        **extra,
    })
    return webdriver.Remote(URL, options=options)


@contextmanager
def opened(udid, port=8100):
    with ios_session(udid, "com.apple.Preferences", port) as driver:
        driver.implicitly_wait(5)
        driver.find_element("accessibility id", GENERAL)
        yield driver


def require_simulator(udid):
    listing = subprocess.check_output(["xcrun", "simctl", "list", "devices", "booted", "-j"])
    for group in json.loads(listing)["devices"].values():
        for device in group:
            if __debug__ and device["udid"] == udid:
                return device["name"]
    raise ValueError("Use a booted disposable simulator and enable assertions")


def evaluate(udid):
    require_simulator(udid)

    def generate(previous=None):
        with opened(udid) as driver:
            driver.implicitly_wait(0)
            return generate_test("ios", driver.session_id, URL, previous)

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
