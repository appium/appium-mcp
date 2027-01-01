"""Exercise two identical Android DocumentsUI cards in an empty Downloads grid."""
import sys
from contextlib import ExitStack, contextmanager

from android_device import URL, session, shell, verify_release
from device_turn import generate_test
from generated import checked_function, settings_source

PACKAGE = "com.google.android.documentsui"
CARD = ("id", PACKAGE + ":id/item_root")
RESULT = ("xpath", '//*[@text="McpResult"]')


@contextmanager
def downloads(serial):
    with session(serial, PACKAGE, "com.android.documentsui.ViewDownloadsActivity",
                 intentAction="android.intent.action.VIEW_DOWNLOADS") as driver:
        driver.implicitly_wait(5)
        driver.find_element(*CARD)
        driver.implicitly_wait(0)
        cards = driver.find_elements(*CARD)
        assert len(cards) == 2
        assert [card.find_element("id", "android:id/title").text for card in cards] == ["McpAlpha", "McpZulu"]
        assert not driver.find_elements(*RESULT)
        yield driver
        driver.implicitly_wait(5)
        driver.find_element(*RESULT)


def evaluate(serial):
    print("Starting setup")
    verify_release(serial, PACKAGE, "14-10541443", 340818080)
    with ExitStack() as cleanup:
        assert not shell(serial, "ls", "-A", "/sdcard/Download")
        for folder in ("McpZulu", "McpZulu/McpResult", "McpAlpha"):
            path = "/sdcard/Download/" + folder
            shell(serial, "mkdir", path)
            cleanup.callback(shell, serial, "rmdir", path)
        with downloads(serial) as driver:
            print("Agent ready")
            proposal = generate_test("files", driver.session_id, URL, settings_source(CARD, RESULT))
        locator = proposal["locator"]
        assert locator["strategy"] == "xpath"
        scoped = ("xpath", locator["selector"])
        repaired = checked_function(proposal["code"], settings_source(scoped, RESULT), "test_settings")
        print("Repair accepted")
        with downloads(serial) as driver:
            assert len(driver.find_elements(*scoped)) == 1
            driver.implicitly_wait(5)
            repaired(driver)
    print("Repeated folder repair passed in a fresh session")


if __name__ == "__main__":
    evaluate(sys.argv[1])
