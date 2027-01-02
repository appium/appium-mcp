"""Generate or repair a standalone Python test using only the open screen."""
import argparse
from contextlib import contextmanager

import android_device
import calculator
import ios_settings
from device_turn import generate_test
from generated import checked_function, reproduce_missing
from repository import reject


def source(button, result):
    return f"""def test_sum(driver):
    driver.find_element({button[0]!r}, {button[1]!r}).click()
    assert driver.find_element({result[0]!r}, {result[1]!r}).text == '5'
"""


@contextmanager
def prepared(device, ios):
    if ios:
        with ios_settings.ios_session(device, "io.appium.TestApp", port=8101) as driver:
            driver.find_element("accessibility id", "ComputeSumButton").click()
            for field, value in [("IntegerA", "2"), ("IntegerB", "3")]:
                driver.find_element("accessibility id", field).send_keys(value)
            assert driver.find_element("accessibility id", "Answer").text == "0"
            yield driver
    else:
        with calculator.prepared(device, "clear") as (driver, result):
            for key in ("2", "plus", "3"):
                driver.find_element("id", calculator.PREFIX + "btn_" + key).click()
            assert result.text == "2+3"
            yield driver


def evaluate(device, repair):
    print("Starting setup")
    ios = not device.startswith("emulator-")
    if ios:
        ios_settings.require_simulator(device)
        url = ios_settings.URL
        button = ("accessibility id", "ComputeSumButton")
        answer = ("accessibility id", "Answer")
        stale = ("accessibility id", "OldSum")
    else:
        android_device.verify_release(device, calculator.PACKAGE, "1.3.0", 9)
        url = android_device.URL
        button = ("id", calculator.PREFIX + "btn_equals")
        answer = ("id", calculator.PREFIX + "result")
        stale = ("id", calculator.PREFIX + "old_sum")
    previous = source(button, stale) if repair else None
    if previous:
        with prepared(device, ios) as driver:
            broken = checked_function(previous, previous, "test_sum")
            reproduce_missing(driver, broken, stale, answer)
            assert driver.find_element(*answer).text == "5"
    with prepared(device, ios) as driver:
        print("Agent ready")
        result = generate_test("sum" if ios else "androidSum", driver.session_id, url, previous)
        if driver.find_element(*answer).text != "5":
            reject("outcome")
        print("Display matched")
    try:
        test = checked_function(result, source(button, answer), "test_sum")
    except (SyntaxError, ValueError):
        reject("syntax")
    print("Review accepted")
    with prepared(device, ios) as driver:
        test(driver)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("device")
    parser.add_argument("--repair", action="store_true")
    evaluate(**vars(parser.parse_args()))
