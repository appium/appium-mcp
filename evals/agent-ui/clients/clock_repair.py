"""Repair an ambiguous arrow ID without changing either alarm."""
import sys
from contextlib import contextmanager

from android_device import URL, session, verify_release
from device_turn import generate_test
from generated import checked_function, settings_source

PACKAGE = "com.google.android.deskclock"
ARROW = ("id", PACKAGE + ":id/arrow")
EXPAND = ("accessibility id", "Expand 9:00 AM alarm")
COLLAPSE = ("accessibility id", "Collapse 9:00 AM alarm")
OTHER = ("accessibility id", "Expand 8:30 AM alarm")


@contextmanager
def alarms(serial):
    with session(serial, PACKAGE, "com.android.deskclock.DeskClock") as driver:
        driver.implicitly_wait(5)
        driver.find_element(*OTHER)
        driver.find_element(*EXPAND)
        driver.implicitly_wait(0)
        assert len(driver.find_elements(*ARROW)) == 2
        try:
            yield driver
            driver.implicitly_wait(5)
            driver.find_element(*OTHER)
            driver.find_element(*COLLAPSE)
        finally:
            driver.implicitly_wait(0)
            for arrow in driver.find_elements(*COLLAPSE):
                arrow.click()


def evaluate(serial):
    verify_release(serial, PACKAGE, "7.5 (563137996)", 76002074)
    with alarms(serial) as driver:
        broken = settings_source(ARROW, COLLAPSE)
        code = generate_test("clock-turn.mjs", driver.session_id, URL, broken)
    repaired = checked_function(code, settings_source(EXPAND, COLLAPSE), "test_settings")
    with alarms(serial) as driver:
        driver.implicitly_wait(5)
        repaired(driver)
    print("Clock repair passed in a fresh session")


if __name__ == "__main__":
    evaluate(sys.argv[1])
