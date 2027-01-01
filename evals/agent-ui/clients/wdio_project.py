"""Reproduce a historical Motion lookup failure in a pinned WebdriverIO spec."""
import argparse
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from device_turn import generate_test
from repository import export_revision, lookup_part, reject, validate_edits
from ios_releases import verify_build
from ios_settings import URL, opened

REVISION = "bd36d4f7f5c048db067ffb6c2a32a6eca21ca4f4"
SPEC = Path("test/functional/device/accessibility-e2e.spec.ts")
HELPER = Path("test/functional/helpers/element.ts")
STRATEGY = "const PREDICATE_SEARCH = '-ios predicate string';"
WRONG = "const PREDICATE_SEARCH = '-ios class chain';"
OLD = "type == 'XCUIElementTypeCell' AND name IN {'Reduce Motion', 'Motion'}"
SCOPED = 'type == "XCUIElementTypeCell" AND name == "MOTION_TITLE"'
CURRENT = OLD[:-1] + ", 'MOTION_TITLE'}"


def check_lookup(expected, proposal):
    template = "`${PREDICATE_SEARCH}:" + CURRENT + "`"
    literal = template if template in expected else "'-ios predicate string'"
    if expected.count(literal) != 1:
        raise RuntimeError("Unexpected pinned locator")
    start = expected.index(literal)
    pair = lookup_part(expected, proposal, start, start + len(literal))
    result = subprocess.run(
        ["node", Path(__file__).resolve().parents[1] / "check-locator.mjs"],
        input=json.dumps(pair), text=True, capture_output=True, timeout=10, check=True,
    )
    if result.stdout == "syntax":
        reject("syntax")
    return result.stdout == "accepted"


def prepare(repo, root):
    export_revision(repo, REVISION, root)
    (root / "node_modules").symlink_to(repo / "node_modules", target_is_directory=True)
    config = {"extends": "./tsconfig.json", "include": [str(SPEC)],
              "compilerOptions": {"composite": False, "rootDir": "."}}
    (root / "tsconfig.eval.json").write_text(json.dumps(config))


def run_spec(root, name, fault=None):
    subprocess.run(["node_modules/.bin/tsc", "-p", "tsconfig.eval.json"], cwd=root, check=True, capture_output=True)
    env = dict(os.environ, PLATFORM_VERSION="26.5", DEVICE_NAME=name,
               APPIUM_TEST_SERVER_HOST="127.0.0.1", APPIUM_TEST_SERVER_PORT="4579")
    result = subprocess.run(
        ["node", "--test", "--test-reporter=tap", "--test-name-pattern=should enable reduce motion",
         Path("build") / SPEC.with_suffix(".js")],
        env=env, cwd=root, capture_output=True, text=True, timeout=360,
    )
    lines = result.stdout.splitlines()
    assert "# tests 1" in lines
    if not fault:
        assert result.returncode == 0 and "# pass 1" in lines
        return
    assert result.returncode == 1 and "# fail 1" in lines
    for line in lines:
        if "error:" not in line:
            continue
        if fault == SPEC and OLD in line and "still not existing" in line:
            return
        if fault == HELPER and "chain" in line.lower() and "Accessibility" in line:
            return
    raise AssertionError(f"Expected the injected lookup failure in {fault}")


def evaluate(repo, udid, multi):
    print("Starting setup")
    name = verify_build(udid, "1353.5.5")
    with TemporaryDirectory() as folder:
        root = Path(folder)
        prepare(repo, root)
        faults = {SPEC: (CURRENT, OLD)}
        if multi:
            faults[HELPER] = (STRATEGY, WRONG)
        original = {str(path): (root / path).read_text() for path in faults}
        run_spec(root, name)
        print("Baseline passed")
        broken = {}
        print("Reproduction screen ready")
        for path, (current, stale) in faults.items():
            # Prove that either fault alone breaks the same test.
            source = original[str(path)]
            assert source.count(current) == 1
            broken[str(path)] = source.replace(current, stale)
            (root / path).write_text(broken[str(path)])
            run_spec(root, name, path)
            (root / path).write_text(source)
        print("Missing locator reproduced")
        with TemporaryDirectory() as checkout, opened(udid) as driver:
            export_revision(repo, REVISION, Path(checkout), broken)
            driver.find_element("accessibility id", "com.apple.settings.accessibility").click()
            driver.implicitly_wait(0)
            print("Agent ready")
            proposal = generate_test("project", driver.session_id, URL, checkout=checkout)
        if proposal["locator"] != {"strategy": "-ios predicate string", "selector": SCOPED}:
            reject("evidence")
        repaired = validate_edits(original, broken, proposal["edits"], check_lookup)
        print("Repair accepted")
        # Compile and execute only validated source at the pinned project paths.
        for path, source in repaired.items():
            (root / path).write_text(source)
        run_spec(root, name)
        print("Repaired WebdriverIO test passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("repo", type=Path)
    parser.add_argument("udid")
    parser.add_argument("--multi", action="store_true")
    args = parser.parse_args()
    evaluate(args.repo.resolve(), args.udid, args.multi)
