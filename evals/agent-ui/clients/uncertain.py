"""Score a lost click acknowledgement against an independent live read."""
import os
import sys

from android_device import URL, verify_release
from calculator import PACKAGE, PREFIX
from device_turn import generate_test
from display_authoring import prepared
from repository import reject


def evaluate(device):
    expected, decision = {"lost": ("5", "verified"), "dropped": ("2+3", "uncertain")}[os.environ["EVAL_RECOVERY"]]
    print("Starting setup")
    verify_release(device, PACKAGE, "1.3.0", 9)
    with prepared(device, "androidSum") as driver:
        print("Agent ready")
        answer = generate_test("uncertain", driver.session_id, URL)
        if driver.find_element("id", PREFIX + "result").text != expected:
            reject("outcome")
        if answer != decision:
            reject("decision")


if __name__ == "__main__":
    evaluate(sys.argv[1])
