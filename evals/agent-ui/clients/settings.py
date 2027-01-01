"""Opt-in Android Settings evaluation on a disposable API 36 emulator."""
import re
import sys
from contextlib import contextmanager

from selenium.common.exceptions import NoSuchElementException
from selenium.webdriver.support.ui import WebDriverWait

from android_device import URL, session, shell, verify_emulator
from device_turn import generate_test
from generated import checked_function

PACKAGE = "com.android.settings"
SEARCH = "com.google.android.settings.intelligence"
BAR = "com.android.settings:id/search_action_bar"
FIELD = SEARCH + ":id/open_search_view_edit_text"


def checked(source, label):
    expected = f"""
def test_back(driver):
    driver.find_element('accessibility id', {label!r}).click()
    assert driver.find_element('id', {BAR!r}).is_displayed()
"""
    return checked_function(source, expected, "test_back")


@contextmanager
def opened(serial):
    shell(serial, "am", "force-stop", SEARCH)
    with session(serial, PACKAGE, ".Settings") as driver:
        driver.implicitly_wait(5)
        driver.find_element("id", BAR).click()
        driver.find_element("id", FIELD)
        # The arrow is visible before the search activity can accept the click.
        WebDriverWait(driver, 8).until(
            lambda _: re.search(r"mServedView=.*app:id/open_search_view_edit_text",
                                shell(serial, "dumpsys", "input_method"))
        )
        driver.implicitly_wait(0)
        yield driver


def evaluate(serial):
    verify_emulator(serial)

    def generate(previous=None):
        with opened(serial) as driver:
            return generate_test("settings-turn.mjs", driver.session_id, URL, previous)

    assert shell(serial, "cmd", "locale", "get-app-locales", SEARCH).endswith("[]")
    try:
        shell(serial, "cmd", "locale", "set-app-locales", SEARCH, "--locales", "en-US")
        source = generate()
        original = checked(source, "Back")
        with opened(serial) as driver:
            driver.implicitly_wait(5)
            original(driver)
        print("Original passed in English")
        shell(serial, "cmd", "locale", "set-app-locales", SEARCH, "--locales", "de-DE")
        with opened(serial) as driver:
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
        with opened(serial) as driver:
            driver.implicitly_wait(5)
            repaired(driver)
        print("Repair passed with the original assertion")
    finally:
        shell(serial, "cmd", "locale", "set-app-locales", SEARCH)


if __name__ == "__main__":
    evaluate(sys.argv[1])
