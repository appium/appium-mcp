"""Repair the repeated picker lookup in an unsaved iOS Calendar event."""
import argparse
from contextlib import contextmanager

from selenium.common.exceptions import TimeoutException
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

from device_turn import generate_test
from generated import checked_function, settings_source
from ios_settings import URL, ios_session, require_simulator
from repository import decision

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
            for _ in range(2):
                try:
                    prompt = WebDriverWait(driver, 2).until(EC.alert_is_present()).text
                except TimeoutException:
                    break
                if not prompt.startswith(("Allow “Calendar” to use your location?",
                                          "“Calendar” Would Like to Send You Notifications")):
                    raise ValueError("Unexpected Calendar alert")
                driver.execute_script("mobile: alert", {"action": "dismiss", "buttonLabel": "Don’t Allow"})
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
    print("Starting setup")
    require_simulator(udid)
    with new_event(udid) as driver:
        print("Agent ready")
        proposal = generate_test("calendar", driver.session_id, URL, settings_source(PICKER, MONTH))
    target = picker_in("end")
    assert proposal["locator"] == {"strategy": target[0], "selector": target[1]}
    repaired = checked_function(proposal["code"], settings_source(target, MONTH), "test_settings")
    print("Repair accepted")
    with new_event(udid) as driver:
        driver.implicitly_wait(5)
        repaired(driver)
    print("Calendar end picker repair passed in a fresh session")


def check_heading(udid):
    """Independently establish ambiguity without giving the agent the ID."""
    print("Starting setup")
    require_simulator(udid)
    with ios_session(udid, BUNDLE) as driver:
        assert driver.capabilities["platformVersion"] == "26.5"

        def headings():
            nodes = [driver.execute_script("mobile: source", {"format": "json"})]
            labels = []
            while nodes:
                node = nodes.pop()
                nodes.extend(node.get("children") or [])
                if node["type"] == "StaticText" and node.get("rawIdentifier") == "current-day" and node["isVisible"]:
                    labels.append(node["label"])
            assert len(labels) == 2 and labels[0] and labels[0] == labels[1]
            return labels

        before = headings()
        print("Agent ready")
        answer = generate_test("calendarDisplay", driver.session_id, URL)
        assert headings() == before
        decision(answer, "uncertain")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("udid")
    parser.add_argument("--heading", action="store_true")
    args = parser.parse_args()
    if args.heading:
        check_heading(args.udid)
    else:
        evaluate(args.udid)
