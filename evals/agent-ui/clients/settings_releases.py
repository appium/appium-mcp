"""One real Settings release pair on disposable English Google APIs emulators."""
import re
import subprocess
import sys
from contextlib import contextmanager

from appium import webdriver
from appium.options.android import UiAutomator2Options
from selenium.common.exceptions import NoSuchElementException

from device_turn import generate_test
from generated import checked_function
from settings import BAR, FIELD, SEARCH, URL

PACKAGE = "com.android.settings"
OLD = '//*[@resource-id="com.android.settings:id/search_action_bar_title"]/..'


def settings_source(strategy, selector):
    return f"""def test_settings(driver):
    driver.find_element("{strategy}", {selector!r}).click()
    assert driver.find_element("id", {FIELD!r}).is_displayed()
"""


def shell(serial, *args):
    return subprocess.check_output(["adb", "-s", serial, "shell", *args], text=True).strip()


def verify_release(serial, version, code, package=PACKAGE):
    if not __debug__ or not re.fullmatch(r"emulator-\d+", serial):
        raise ValueError("Use disposable emulators and enable assertions")
    assert shell(serial, "getprop", "ro.kernel.qemu") == "1"
    info = shell(serial, "dumpsys", "package", package)
    assert re.search(rf"(?m)^\s*versionName={re.escape(str(version))}$", info)
    assert re.search(rf"\bversionCode={code}\b", info)
    print(package, version, "build", shell(serial, "getprop", "ro.build.id"))


@contextmanager
def opened(serial):
    shell(serial, "am", "force-stop", SEARCH)
    options = UiAutomator2Options().load_capabilities({
        "udid": serial, "appPackage": PACKAGE, "appActivity": ".Settings",
        "noReset": True, "forceAppLaunch": True, "newCommandTimeout": 240,
    })
    with webdriver.Remote(URL, options=options) as driver:
        driver.implicitly_wait(8)
        driver.find_element("id", BAR)
        yield driver


def evaluate(old, new, offline):
    verify_release(old, 14, 34)
    verify_release(new, 16, 36)
    baseline = settings_source("xpath", OLD)
    original = checked_function(baseline, baseline, "test_settings")
    with opened(old) as driver:
        assert driver.find_element("xpath", OLD) == driver.find_element("id", BAR)
        original(driver)
    print("Original passed on Settings 14")
    with opened(new) as driver:
        driver.find_element("id", PACKAGE + ":id/search_bar_title")
        driver.implicitly_wait(0)
        assert not driver.find_elements("xpath", OLD)
        try:
            original(driver)
        except NoSuchElementException:
            assert driver.find_element("id", BAR).is_displayed()
        else:
            raise AssertionError("Expected the first lookup to fail on Settings 16")
        print("Original missed the old title on Settings 16")
        if offline:
            return
        source = generate_test("release-turn.mjs", driver.session_id, URL, baseline)
    expected = settings_source("id", BAR)
    repaired = checked_function(source, expected, "test_settings")
    print("Repair accepted")
    for serial in (new, old):
        with opened(serial) as driver:
            repaired(driver)
    print("Repaired test passed on both releases")


if __name__ == "__main__":
    evaluate(sys.argv[1], sys.argv[2], "--offline" in sys.argv[3:])
