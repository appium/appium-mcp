"""Discover a regression in the Android Settings quickstarts of the Appium repository."""
import argparse
import ast
import os
import subprocess
import sys
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory

from android_device import URL, session, verify_release
from device_turn import generate_test
from syntax_check import check_syntax
from repository import decision, export_revision, lookup_part, reject, validate_edits

REVISION = "d7b0d38b3d4fe444be5ee6a93882cf94f0ff4512"
CURRENT = '//*[@text="Apps"]'
STALE = '//*[@text="Applications"]'

# Allow only the known row locator, even if the model returns executable source.
ROW = ('//*[@class="android.widget.LinearLayout" and @clickable="true"'
       ' and count(.//*[@resource-id="android:id/title"])=1'
       ' and .//*[@class="android.widget.TextView" and @displayed="true"'
       ' and @resource-id="android:id/title" and @text="Apps"]]')


def check_lookup(expected, proposal):
    """Allow a different spelling of the verified call, never a different operation."""
    ruby = "d.find_element :xpath" in expected
    start = expected.index("d.find_element" if ruby else "self.driver.find_element")
    end = expected.index(" }.click" if ruby else "\n", start)
    call, candidate = lookup_part(expected, proposal, start, end)
    if "#" in candidate:
        reject("syntax")
    if ruby:
        check_syntax("ruby", call, candidate)
    else:
        try:
            actual = ast.parse(candidate, mode="eval")
        except SyntaxError:
            reject("syntax")
        trusted = ast.parse(call, mode="eval")
        if not isinstance(actual.body, ast.Call):
            reject("lookup")
        values = [kw.value for kw in actual.body.keywords if kw.arg == "value"]
        if len(values) != 1 or not isinstance(values[0], ast.Constant):
            reject("lookup")
        value = values[0].value
        values[0].value = ROW
        if ast.dump(actual) != ast.dump(trusted):
            reject("lookup")
        if value != ROW:
            check_syntax("xpath", ROW, value)
    return True


def legacy_client(source):
    """Reintroduce the constructor and missing import from before Appium #19177."""
    return source.replace("from appium.options.android import UiAutomator2Options\n", "").replace(
        "options=UiAutomator2Options().load_capabilities(capabilities)", "capabilities")


def check_client(expected, proposal):
    """Match complete programs against a bounded set of equivalent setup calls."""
    if not proposal.isascii() or len(proposal) > len(expected) + 2048 or "#" in proposal:
        reject("bounds")

    def program(text):
        try:
            tree = ast.parse(text)
        except (SyntaxError, ValueError, RecursionError):
            reject("syntax")
        # The three Appium imports may appear in any order after unittest.
        imports = tree.body[1:4]
        if len(imports) != 3 or not all(isinstance(node, ast.ImportFrom) for node in imports):
            reject("scope")
        tree.body[1:4] = sorted(imports, key=ast.dump)
        return ast.dump(tree)

    # Compare complete ASTs against trusted forms. The Python client returns
    # self from load_capabilities and names its first parameter command_executor.
    actual = program(proposal)
    options = "UiAutomator2Options().load_capabilities(capabilities)"
    call = f"self.driver = webdriver.Remote(appium_server_url, options={options})"
    for url in ("appium_server_url", "command_executor=appium_server_url"):
        remote = f"self.driver = webdriver.Remote({url}, options=options)"
        for setup in (
            f"self.driver = webdriver.Remote({url}, options={options})",
            f"options = {options}\n        {remote}",
            f"options = UiAutomator2Options()\n        options.load_capabilities(capabilities)\n        {remote}",
        ):
            if actual == program(expected.replace(call, setup)):
                return True
    return False


def run_test(root, serial, language, source, failure=None):
    # Bind the original test to our disposable emulator. Keep the outcome check
    # and connection overrides out of the checkout shown to the agent.
    source = source.replace("http://localhost:4723", URL)
    if language == "python":
        command = sys.executable
        source = source.replace("language='en',", f"udid='{serial}', noReset=True,")
        source = source.replace("locale='US'", "forceAppLaunch=True")
        source = source.replace("el.click()", """el.click()
        self.driver.implicitly_wait(5)
        self.assertTrue(self.driver.find_element(AppiumBy.XPATH, '//*[@text="Default apps"]').is_displayed())""")
    else:
        command = os.environ.get("RUBY", "ruby")
        source = source.replace("language: 'en',", f"udid: '{serial}', noReset: true,")
        source = source.replace("locale: 'US'", "forceAppLaunch: true")
        if failure:
            source = source.replace("@driver.wait {", "@driver.wait(timeout: 5) {")
        source = source.replace("}.click", """}.click
    assert(@driver.wait { |d| d.find_element(:xpath, '//*[@text="Default apps"]').displayed? })""")
    assert URL in source and serial in source and 'Default apps' in source and 'forceAppLaunch' in source
    result = subprocess.run([command, "-"], input=source, cwd=root, capture_output=True, text=True, timeout=150)
    output = result.stdout + result.stderr
    if failure == "client":
        assert result.returncode != 0 and "TypeError" in output and "required keyword-only argument: 'options'" in output
    elif failure:
        assert result.returncode != 0 and ("NoSuchElement" in output or "TimeoutError" in output)
    else:
        assert result.returncode == 0 and ("Ran 1 test" in output or "1 tests, 1 assertions" in output)


def evaluate(repo, serial, language, client=False):
    print("Starting setup")
    if client and version("Appium-Python-Client") != "5.3.1":
        raise ValueError("Use Appium-Python-Client 5.3.1 for this historical case")
    verify_release(serial, "com.android.settings", 14, 34)
    ext = "py" if language == "python" else "rb"
    path = f"packages/appium/sample-code/quickstarts/{ext}/test.{ext}"
    with TemporaryDirectory() as folder:
        root = Path(folder)
        export_revision(repo, REVISION, root)
        source = (root / path).read_text()
        assert source.count(CURRENT) == 1
        run_test(root, serial, language, source)
        print("Baseline passed")
        broken = {path: legacy_client(source) if client else source.replace(CURRENT, STALE)}
        print("Reproduction screen ready")
        run_test(root, serial, language, broken[path], failure="client" if client else "locator")

        with TemporaryDirectory() as checkout, session(serial, "com.android.settings", ".Settings") as driver:
            export_revision(repo, REVISION, Path(checkout), broken)
            driver.implicitly_wait(5)
            assert driver.find_element("xpath", CURRENT).is_displayed()
            driver.implicitly_wait(0)
            if not client:
                assert not driver.find_elements("xpath", STALE)
            print("Agent ready")
            scenario = "client" if client else language
            proposal = generate_test(scenario, driver.session_id, URL, checkout=checkout)
        if client:
            edits = decision(proposal["answer"], "repair")
            if not proposal["verified"]:
                reject("evidence")
            repaired = validate_edits({path: source}, broken, edits, check_client)
        else:
            if proposal["locator"] != {"strategy": "xpath", "selector": ROW}:
                reject("evidence")
            expected = {path: source.replace(CURRENT, ROW)}
            repaired = validate_edits(expected, broken, proposal["edits"], check_lookup)
        print("Repair accepted")
        run_test(root, serial, language, repaired[path])
        print("Repaired Settings test passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("repo", type=Path)
    parser.add_argument("serial")
    parser.add_argument("language", choices=["python", "ruby"])
    parser.add_argument("--client", action="store_true")
    args = parser.parse_args()
    if args.client and args.language != "python":
        parser.error("The historical client defect requires Python")
    evaluate(args.repo.resolve(), args.serial, args.language, args.client)
