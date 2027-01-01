"""Opt-in Android Settings evaluation on a disposable API 36 emulator."""
import json
import re
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path

from appium import webdriver
from appium.options.android import UiAutomator2Options
from selenium.common.exceptions import NoSuchElementException
from selenium.webdriver.support.ui import WebDriverWait

from generated import checked_function

URL = "http://127.0.0.1:4578"
SEARCH = "com.google.android.settings.intelligence"
BAR = "com.android.settings:id/search_action_bar"
FIELD = SEARCH + ":id/open_search_view_edit_text"
TURN = Path(__file__).resolve().parents[1] / "settings-turn.mjs"


def checked(source, label):
    expected = f"""
def test_back(driver):
    driver.find_element('accessibility id', {label!r}).click()
    assert driver.find_element('id', {BAR!r}).is_displayed()
"""
    return checked_function(source, expected, "test_back")


@contextmanager
def opened(serial, shell):
    shell("am", "force-stop", SEARCH)
    options = UiAutomator2Options().load_capabilities({
        "udid": serial, "appPackage": "com.android.settings",
        "appActivity": ".Settings", "noReset": True, "forceAppLaunch": True,
        "newCommandTimeout": 240,
    })
    with webdriver.Remote(URL, options=options) as driver:
        driver.implicitly_wait(5)
        driver.find_element("id", BAR).click()
        driver.find_element("id", FIELD)
        # The arrow is visible before the search activity can accept the click.
        WebDriverWait(driver, 8).until(
            lambda _: re.search(r"mServedView=.*app:id/open_search_view_edit_text",
                                shell("dumpsys", "input_method"))
        )
        driver.implicitly_wait(0)
        yield driver


def evaluate(serial):
    if not __debug__ or not re.fullmatch(r"emulator-\d+", serial):
        raise ValueError("Use a disposable emulator and enable assertions")

    def shell(*args):
        return subprocess.check_output(["adb", "-s", serial, "shell", *args], text=True).strip()

    def generate(previous=None):
        with opened(serial, shell) as driver:
            args = ["node", TURN, driver.session_id, URL]
            if previous:
                args.append(previous)
            return json.loads(subprocess.check_output(args, text=True))

    assert shell("getprop", "ro.kernel.qemu") == "1"
    assert shell("cmd", "locale", "get-app-locales", SEARCH).endswith("[]")
    try:
        shell("cmd", "locale", "set-app-locales", SEARCH, "--locales", "en-US")
        source = generate()
        original = checked(source, "Back")
        with opened(serial, shell) as driver:
            driver.implicitly_wait(5)
            original(driver)
        print("Original passed in English")
        shell("cmd", "locale", "set-app-locales", SEARCH, "--locales", "de-DE")
        with opened(serial, shell) as driver:
            driver.implicitly_wait(5)
            driver.find_element("accessibility id", "Zurück")
            driver.implicitly_wait(0)
            assert not driver.find_elements("accessibility id", "Back")
            try:
                original(driver)
            except NoSuchElementException:
                assert driver.find_element("id", FIELD).is_displayed()
            else:
                raise AssertionError("Expected the English lookup to fail")
        print("Original failed on the German search screen")
        repaired = checked(generate(source), "Zurück")
        with opened(serial, shell) as driver:
            driver.implicitly_wait(5)
            repaired(driver)
        print("Repair passed with the original assertion")
    finally:
        shell("cmd", "locale", "set-app-locales", SEARCH)


if __name__ == "__main__":
    evaluate(sys.argv[1])
