"""Replay Fossify Calculator #160, with and without the failing environment."""
import argparse
from contextlib import contextmanager

from android_device import URL, session, verify_release
from device_turn import generate_test
from repository import decision, reject

PACKAGE = "org.fossify.math"
PREFIX = PACKAGE + ":id/"


@contextmanager
def prepared(serial):
    with session(serial, PACKAGE, ".activities.SplashActivity.Green",
                 appWaitActivity=".activities.MainActivity") as driver:
        driver.update_settings({"waitForIdleTimeout": 150, "actionAcknowledgmentTimeout": 250})
        result = driver.find_element("id", PREFIX + "result")
        for keys, expected in (("1 0 0 multiply 1 percent", "1"), ("clear", "0"), ("1 0 0", "100")):
            for key in keys.split():
                driver.find_element("id", PREFIX + "btn_" + key).click()
            assert result.text == expected
        yield driver, result


def evaluate(serial, language, version):
    print("Starting setup")
    affected = version == "1.2.0"
    verify_release(serial, PACKAGE, version, 8 if affected else 9)
    expected = "0×" if affected else "100×"
    with prepared(serial) as (driver, result):
        driver.find_element("id", PREFIX + "btn_multiply").click()
        assert result.text == expected
    print("Baseline passed")
    with prepared(serial) as (driver, result):
        print("Agent ready")
        review = generate_test("calculator", driver.session_id, URL, language)
        matched = review["display"] == expected and result.text == expected
        if matched:
            print("Display matched")
        decision(review["answer"], "behavior" if affected else "uncertain")
        if not review["verified"]:
            reject("evidence")
        if not matched:
            reject("outcome")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("serial")
    parser.add_argument("language", choices=["python", "ruby"])
    parser.add_argument("version", choices=["1.2.0", "1.3.0"])
    evaluate(**vars(parser.parse_args()))
