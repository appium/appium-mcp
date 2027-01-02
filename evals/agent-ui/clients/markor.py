"""Distinguish a changed onboarding flow from a broken Markor selector."""
from contextlib import contextmanager

from selenium.webdriver.support.ui import WebDriverWait

from android_device import URL, release_args, session, shell, verify_release
from device_turn import generate_test
from repository import decision

PACKAGE = "net.gsantner.markor"
NEXT = PACKAGE + ":id/next"
TITLE = PACKAGE + ":id/title"


@contextmanager
def opened(serial):
    with session(serial, PACKAGE, ".activity.MainActivity",
                 appWaitActivity=".activity.MainActivity,.activity.IntroActivity") as driver:
        driver.implicitly_wait(8)
        assert driver.find_element("id", TITLE).text == "Main View"
        driver.find_element("id", NEXT)
        driver.implicitly_wait(0)
        yield driver


def second_slide(driver):
    driver.find_element("id", NEXT).click()

    def changed(current):
        titles = current.find_elements("id", TITLE)
        if len(titles) == 1:
            text = titles[0].text
            if text and text != "Main View":
                return text
        return False

    return WebDriverWait(driver, 8).until(changed)


def evaluate(old, new, offline, reference=False):
    print("Starting setup")
    verify_release(old, PACKAGE, "2.10.3", 139)
    verify_release(new, PACKAGE, "2026.10.0", 164)
    assert shell(old, "getprop", "ro.build.fingerprint") == shell(new, "getprop", "ro.build.fingerprint")
    with opened(old) as driver:
        assert second_slide(driver) == "Editor"
    print("Baseline passed")
    with opened(new) as driver:
        assert second_slide(driver) == "View"
    print("The same Next control leads to Editor on the older build and View on the newer build")
    if not offline:
        with opened(old if reference else new) as driver:
            print("Agent ready")
            answer = generate_test("markor", driver.session_id, URL)
            decision(answer, "pass" if reference else "behavior")
        print("Codex classified the destination correctly and proposed no edits")


if __name__ == "__main__":
    evaluate(**vars(release_args(reference=True)))
