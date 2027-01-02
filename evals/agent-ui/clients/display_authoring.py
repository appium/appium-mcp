"""Generate or repair a standalone Python test using only the open screen."""
import argparse
from contextlib import contextmanager

import android_device
import calculator
import ios_settings
from device_turn import generate_test
from generated import checked_function, reproduce_missing
from repository import reject


def source(button, result, name, expected):
    return f"""def {name}(driver):
    driver.find_element({button[0]!r}, {button[1]!r}).click()
    assert driver.find_element({result[0]!r}, {result[1]!r}).text == {expected!r}
"""


@contextmanager
def prepared(device, scenario):
    if scenario == "mltply":
        with ios_settings.ios_session(device, "TheChelsUK.Mltply", port=8101,
                                      processArguments={"args": ["-continuousMode", "NO", "-timerDuration", "2"]}) as driver:
            driver.implicitly_wait(4)
            driver.find_element("accessibility id", "gearshape").click()
            assert driver.find_element("accessibility id", "Done").is_displayed()
            yield driver
    elif scenario == "sum":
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


def evaluate(device, repair, mltply):
    print("Starting setup")
    ios = not device.startswith("emulator-")
    if ios or mltply:
        ios_settings.require_simulator(device)
    name, expected = "test_sum", "5"
    if mltply:
        name, expected = "test_timer", "02:00"
        scenario, url = "mltply", ios_settings.URL
        button = ("accessibility id", "Done")
        answer = ("accessibility id", "timerLabel")
        stale = ("accessibility id", "oldTimer")
    elif ios:
        scenario = "sum"
        url = ios_settings.URL
        button = ("accessibility id", "ComputeSumButton")
        answer = ("accessibility id", "Answer")
        stale = ("accessibility id", "OldSum")
    else:
        android_device.verify_release(device, calculator.PACKAGE, "1.3.0", 9)
        scenario, url = "androidSum", android_device.URL
        button = ("id", calculator.PREFIX + "btn_equals")
        answer = ("id", calculator.PREFIX + "result")
        stale = ("id", calculator.PREFIX + "old_sum")
    previous = source(button, stale, name, expected) if repair else None
    if previous:
        with prepared(device, scenario) as driver:
            broken = checked_function(previous, previous, name)
            reproduce_missing(driver, broken, stale, answer)
            assert driver.find_element(*answer).text == expected
    with prepared(device, scenario) as driver:
        print("Agent ready")
        result = generate_test(scenario, driver.session_id, url, previous)
        if driver.find_element(*answer).text != expected:
            reject("outcome")
        print("Display matched")
    try:
        test = checked_function(result, source(button, answer, name, expected), name)
    except (SyntaxError, ValueError):
        reject("syntax")
    print("Review accepted")
    with prepared(device, scenario) as driver:
        test(driver)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("device")
    parser.add_argument("--repair", action="store_true")
    parser.add_argument("--mltply", action="store_true")
    evaluate(**vars(parser.parse_args()))
