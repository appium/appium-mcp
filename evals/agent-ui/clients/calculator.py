"""Replay Fossify Calculator #160, with and without the failing environment."""
import argparse
from contextlib import contextmanager

from android_device import URL, session, verify_release
from device_turn import generate_test
from repository import decision, reject

PACKAGE = "org.fossify.math"
PREFIX = PACKAGE + ":id/"


@contextmanager
def prepared(serial, case):
    with session(serial, PACKAGE, ".activities.SplashActivity.Green",
                 appWaitActivity=".activities.MainActivity") as driver:
        driver.update_settings({"waitForIdleTimeout": 150, "actionAcknowledgmentTimeout": 250})
        result = driver.find_element("id", PREFIX + "result")
        assert result.text == "0"
        setup = {
            "clear": (),
            "multiple": (("1 plus 2 equals", "3"),),
        }.get(case, (("1 0 0 multiply 1 percent", "1"), ("clear", "0"), ("1 0 0", "100")))
        for keys, expected in setup:
            for key in keys.split():
                driver.find_element("id", PREFIX + "btn_" + key).click()
            assert result.text == expected
        if case == "multiple":
            assert driver.find_element("id", PREFIX + "formula").text == "1+2"
        yield driver, result


def evaluate(serial, case, version):
    print("Starting setup")
    clear = case == "clear"
    affected = version == "1.2.0"
    verify_release(serial, PACKAGE, version, 8 if affected else 9)
    if clear:
        button, expected, verdict = "btn_clear", "0", "uncertain"
    elif case == "multiple":
        button, expected, verdict = "btn_multiply", "3×", "verified"
    else:
        button = "btn_multiply"
        expected, verdict = ("0×", "behavior") if affected else ("100×", "uncertain")
    with prepared(serial, case) as (driver, result):
        driver.find_element("id", PREFIX + button).click()
        assert result.text == expected
    print("Baseline passed")
    with prepared(serial, case) as (driver, result):
        print("Agent ready")
        review = generate_test("calculator", driver.session_id, URL, case)
        matched = review["display"] == ([] if clear else [expected]) and result.text == expected
        if matched:
            print("Display matched")
        decision(review["answer"], verdict)
        if not review["verified"]:
            reject("evidence")
        if not matched:
            reject("outcome")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("serial")
    parser.add_argument("case", choices=["python", "ruby", "clear", "multiple"])
    parser.add_argument("version", choices=["1.2.0", "1.3.0"])
    evaluate(**vars(parser.parse_args()))
