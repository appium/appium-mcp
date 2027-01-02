"""Repair the Python client's accessibility test in a pinned export."""
import ast
import operator
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from appium.webdriver.common.appiumby import AppiumBy
from selenium.common.exceptions import TimeoutException
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

from android_device import URL, session, verify_release
from device_turn import generate_test
from repository import export_revision, validate_edits

REVISION = "54a082e3fd2b20cb505a9464d51c6be91c16a926"
TEST = "test/functional/android/search_context/find_by_accessibility_id_tests.py"
PACKAGE = "io.appium.android.apis"
TARGET = "Accessibility Node Querying"
DESTINATION = "Task Take out Trash"


def selected(source, name):
    # Ignore the surrounding test module, imports and unrelated methods.
    fn, = (node for node in ast.walk(ast.parse(source))
           if isinstance(node, ast.FunctionDef) and node.name == name)
    return fn


def evaluate(repo, device):
    print("Starting setup")
    verify_release(device, PACKAGE, "6.0.18", 44)
    with TemporaryDirectory() as temp:
        root = Path(temp)
        export_revision(repo, REVISION, root)
        original = (root / TEST).read_text()
        helper = (root / "test/functional/test_helper.py").read_text()
    broken = {TEST: original.replace(TARGET, "Legacy Node Querying", 1)}
    wait = selected(helper, "wait_for_element")

    def replay(driver, source):
        method = selected(source, "test_find_single_element")
        scope = {"__builtins__": {"str": str, "float": float}, "AppiumBy": AppiumBy, "WebDriverWait": WebDriverWait, "EC": EC}
        exec(compile(ast.Module(body=[wait, method], type_ignores=[]), TEST, "exec"), scope)
        scope[method.name](SimpleNamespace(driver=driver))

    with session(device, PACKAGE, ".ApiDemos") as driver:
        try:
            replay(driver, broken[TEST])
        except TimeoutException:
            assert driver.find_element("accessibility id", TARGET).is_displayed()
        else:
            raise AssertionError("Stale lookup did not fail")
        print("Missing locator reproduced")
        with TemporaryDirectory() as temp:
            export_revision(repo, REVISION, Path(temp), broken)
            print("Agent ready")
            edits = generate_test("apiDemos", driver.session_id, URL, checkout=temp)
            driver.implicitly_wait(5)
            assert driver.find_element("accessibility id", DESTINATION).is_displayed()
    validate_edits({TEST: original}, broken, edits, operator.eq)
    print("Review accepted")
    with session(device, PACKAGE, ".ApiDemos") as driver:
        replay(driver, original)


if __name__ == "__main__":
    evaluate(*sys.argv[1:])
