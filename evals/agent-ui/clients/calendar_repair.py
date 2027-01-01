"""Repair the repeated picker lookup in an unsaved iOS Calendar event."""
import sys
from contextlib import contextmanager

from selenium.common.exceptions import NoAlertPresentException

from device_turn import generate_test
from generated import checked_function, settings_source
from ios_settings import URL, ios_session, require_simulator

BUNDLE = "com.apple.mobilecal"
PICKER = ("accessibility id", "Date and Time Picker")
MONTH = ("accessibility id", "DatePicker.NextMonth")


def picker_in(row):
    return ("xpath", f'//XCUIElementTypeCell[@name="{row}-date-picker-cell"]'
                     '/XCUIElementTypeButton[@name="Date and Time Picker"]')


@contextmanager
def new_event(udid):
    with ios_session(udid, BUNDLE) as driver:
        try:
            assert driver.capabilities["platformVersion"] == "26.5"
            driver.implicitly_wait(5)
            add = driver.find_element("accessibility id", "add-plus-button")
            try:
                prompt = driver.switch_to.alert.text
            except NoAlertPresentException:
                prompt = ""
            if prompt.startswith("Allow “Calendar” to use your location?"):
                driver.execute_script("mobile: alert", {"action": "dismiss", "buttonLabel": "Don’t Allow"})
            elif prompt:
                raise ValueError("Unexpected Calendar alert")
            add.click()
            driver.find_element("accessibility id", "end-date-picker-cell")
            driver.implicitly_wait(0)
            assert len(driver.find_elements(*PICKER)) == 2
            for row in ("start", "end"):
                assert driver.find_element(*picker_in(row)).is_displayed()
            assert not driver.find_elements(*MONTH)
            yield driver
            driver.implicitly_wait(5)
            assert driver.find_element(*MONTH).is_displayed()
            assert driver.find_element(*picker_in("start")).is_displayed()
            driver.implicitly_wait(0)
            assert not driver.find_elements(*picker_in("end"))
        finally:
            driver.terminate_app(BUNDLE)


def evaluate(udid):
    require_simulator(udid)
    with new_event(udid) as driver:
        proposal = generate_test("calendar-turn.mjs", driver.session_id, URL, settings_source(PICKER, MONTH))
    target = picker_in("end")
    assert proposal["locator"] == {"strategy": target[0], "selector": target[1]}
    repaired = checked_function(proposal["code"], settings_source(target, MONTH), "test_settings")
    with new_event(udid) as driver:
        driver.implicitly_wait(5)
        repaired(driver)
    print("Calendar end picker repair passed in a fresh session")


if __name__ == "__main__":
    evaluate(sys.argv[1])
