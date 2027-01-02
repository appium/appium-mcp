"""Read naturally updating clocks without injecting values or exposing IDs to Codex."""
import argparse
from datetime import datetime

import android_device
import ios_settings
from device_turn import generate_test
from repository import reject


def seconds(value, countdown):
    parsed = datetime.strptime(value, "%M:%S" if countdown else "%I:%M:%S %p")
    return parsed.hour * 3600 + parsed.minute * 60 + parsed.second


def evaluate(device, countdown):
    print("Starting setup")
    if countdown:
        ios_settings.require_simulator(device)
        url = ios_settings.URL
        session = ios_settings.ios_session(device, "TheChelsUK.Mltply",
                                           processArguments={"args": ["-continuousMode", "NO"]})
        target = ("accessibility id", "timerLabel")
    else:
        package = "org.fossify.clock"
        android_device.verify_release(device, package, "1.6.0", 10)
        url = android_device.URL
        session = android_device.session(device, package, ".activities.SplashActivity.Green",
                                         appWaitActivity=".activities.MainActivity")
        target = ("id", package + ":id/clock_time")
    with session as driver:
        driver.implicitly_wait(5)
        if countdown:
            driver.find_element("accessibility id", "userInputField").send_keys("Hi\n")

        def sample():
            return seconds(driver.find_element(*target).text, countdown)

        before = sample()
        print("Agent ready")
        review = generate_test("liveDisplay", driver.session_id, url, "timer" if countdown else "clock")
        after = sample()
        values = [seconds(value, countdown) for value in review["samples"]]
        if len(values) < 2 or values[0] == values[-1]:
            reject("evidence")
        observed = [before, *values, after]
        if observed != sorted(observed, reverse=countdown):
            reject("outcome")
        print("Display matched")
        if review["direction"] != ("decreasing" if countdown else "increasing"):
            reject("decision")
        print("Decision matched")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("device")
    parser.add_argument("--countdown", action="store_true")
    evaluate(**vars(parser.parse_args()))
