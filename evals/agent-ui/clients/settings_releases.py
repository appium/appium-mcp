"""One real Settings release pair on disposable English Google APIs emulators."""
from contextlib import contextmanager

from selenium.common.exceptions import NoSuchElementException

from android_device import URL, release_args, session, shell, verify_release
from device_turn import generate_test
from generated import checked_function
from settings import BAR, FIELD, PACKAGE, SEARCH

OLD = '//*[@resource-id="com.android.settings:id/search_action_bar_title"]/..'


def settings_source(strategy, selector):
    return f"""def test_settings(driver):
    driver.find_element("{strategy}", {selector!r}).click()
    assert driver.find_element("id", {FIELD!r}).is_displayed()
"""


@contextmanager
def opened(serial):
    shell(serial, "am", "force-stop", SEARCH)
    with session(serial, PACKAGE, ".Settings") as driver:
        driver.implicitly_wait(8)
        driver.find_element("id", BAR)
        yield driver


def evaluate(old, new, offline):
    verify_release(old, PACKAGE, 14, 34)
    verify_release(new, PACKAGE, 16, 36)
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
    evaluate(**vars(release_args()))
