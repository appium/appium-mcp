"""Repair a seeded regression in webdriverio/appium-boilerplate."""
import operator
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from android_device import URL, session, verify_release
from device_turn import generate_test
from repository import export_revision, validate_edits

REVISION = "9a43d9595db2f3d54d9b7badb715529ac8d67cd3"
TAB = "tests/screenobjects/components/TabBar.ts"
PACKAGE = "com.wdiodemoapp"


def replay(root, device, missing=False):
    result = subprocess.run(["node", Path(__file__).resolve().with_suffix(".cjs"), device],
                            cwd=root, capture_output=True, timeout=120)
    if result.returncode != (42 if missing else 0):
        raise RuntimeError("Unexpected navigation spec result")


def evaluate(repo, device):
    print("Starting setup")
    verify_release(device, PACKAGE, "2.2.0", 21)
    with TemporaryDirectory() as temp:
        root = Path(temp)
        export_revision(repo, REVISION, root)
        source = (root / TAB).read_text()
        assert source.count("this.tab('Forms')") == 1
        broken = {TAB: source.replace("this.tab('Forms')", "this.tab('OldForms')")}
        (root / TAB).write_text(broken[TAB])
        replay(root, device, missing=True)
    print("Missing locator reproduced")
    with TemporaryDirectory() as temp, session(device, PACKAGE, ".MainActivity") as driver:
        export_revision(repo, REVISION, Path(temp), broken)
        driver.implicitly_wait(5)
        assert driver.find_element("accessibility id", "Forms").is_displayed()
        print("Agent ready")
        edits = generate_test("navigation", driver.session_id, URL, checkout=temp)
        assert driver.find_element("accessibility id", "Forms-screen").is_displayed()
    repaired = validate_edits({TAB: source}, broken, edits, operator.eq)
    print("Review accepted")
    with TemporaryDirectory() as temp:
        export_revision(repo, REVISION, Path(temp), repaired)
        replay(temp, device)


if __name__ == "__main__":
    evaluate(*sys.argv[1:])
