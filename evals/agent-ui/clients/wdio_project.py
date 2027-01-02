"""Diagnose accessibility lookups in a pinned WebdriverIO project."""
import argparse
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from device_turn import generate_test
from repository import decision, export_revision, lookup_part, reject, validate_edits
from ios_releases import verify_build
from ios_settings import URL, opened

REVISION = "bd36d4f7f5c048db067ffb6c2a32a6eca21ca4f4"
SPEC = Path("test/functional/device/accessibility-e2e.spec.ts")
HELPER = Path("test/functional/helpers/element.ts")
STRATEGY = "const PREDICATE_SEARCH = '-ios predicate string';"
WRONG = "const PREDICATE_SEARCH = '-ios class chain';"
OLD = "type == 'XCUIElementTypeCell' AND name IN {'Reduce Motion', 'Motion'}"
CURRENT = OLD[:-1] + ", 'MOTION_TITLE'}"


def check_lookup(expected, proposal, predicate=CURRENT):
    template = "`${PREDICATE_SEARCH}:" + predicate + "`"
    literal = template if template in expected else "'-ios predicate string'"
    if expected.count(literal) != 1:
        raise RuntimeError("Unexpected pinned locator")
    start = expected.index(literal)
    end = start + len(literal)
    # A trailing comma is legal inside driver.$(...), never in a variable initializer.
    argument = expected[:start].endswith(".$(") and expected[end:].startswith(")")
    pair = lookup_part(expected, proposal, start, end, single_argument=argument)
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


def run_spec(root, name, fault=None, setting="motion"):
    subprocess.run(["node_modules/.bin/tsc", "-p", "tsconfig.eval.json"], cwd=root, check=True, capture_output=True)
    env = dict(os.environ, PLATFORM_VERSION="26.5", DEVICE_NAME=name,
               APPIUM_TEST_SERVER_HOST="127.0.0.1", APPIUM_TEST_SERVER_PORT="4579")
    result = subprocess.run(
        ["node", "--test", "--test-reporter=tap", f"--test-name-pattern=should enable reduce {setting}",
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
        if fault == "switch" and "no such element" in line.lower():
            return
        if fault == SPEC and OLD in line and "still not existing" in line:
            return
        if fault == HELPER and "chain" in line.lower() and "Accessibility" in line:
            return
    raise AssertionError(f"Expected the injected lookup failure in {fault}")


def verified_locator(role, identifier):
    return {"strategy": "-ios predicate string",
            "selector": f'type == "XCUIElementType{role}" AND name == "{identifier}"'}


def switch_predicates(setting):
    # Original and corrected predicates from appium-xcuitest-driver #2580.
    label = "Reduce " + setting.title()
    identifier = label.upper().replace(" ", "_")
    prefix = "type == 'XCUIElementTypeSwitch' AND name "
    return prefix + f"IN {{'{label}', '{identifier}'}}", prefix + f"== '{label}'"


def inspect_project(repo, udid, files, setting, history):
    scenario = setting + "Switch" if history else "project"
    cell = "MOTION_TITLE" if setting == "motion" else "DISPLAY_AND_TEXT"
    with TemporaryDirectory() as checkout, opened(udid) as driver:
        export_revision(repo, REVISION, Path(checkout), files)
        driver.find_element("accessibility id", "com.apple.settings.accessibility").click()
        driver.implicitly_wait(0)
        print("Agent ready")
        proposal = generate_test(scenario, driver.session_id, URL, checkout=checkout)
        if proposal["locator"] != verified_locator("Cell", cell):
            reject("evidence")
        if not history:
            return proposal["edits"]
        if proposal["toggle"] != verified_locator("Switch", "REDUCE_" + setting.upper()):
            reject("evidence")
        current, old = switch_predicates(setting)
        assert len(driver.find_elements("-ios predicate string", current)) == 1
        if files:
            assert not driver.find_elements("-ios predicate string", old)
        return decision(proposal["answer"], "repair" if files else "pass")


def evaluate(repo, udid, multi, history=None):
    print("Starting setup")
    name = verify_build(udid, "1353.5.5")
    setting = "transparency" if history in ("transparency", "passing") else "motion"
    predicate, old = switch_predicates(setting) if history else (CURRENT, OLD)
    faults = {} if history == "passing" else {SPEC: (predicate, old)}
    if multi:
        faults[HELPER] = (STRATEGY, WRONG)
    with TemporaryDirectory() as folder:
        root = Path(folder)
        prepare(repo, root)
        run_spec(root, name, setting=setting)
        print("Baseline passed")
        original, broken = {}, {}
        for path, (current, stale) in faults.items():
            # Reproduce each lookup failure in isolation.
            print("Reproduction screen ready")
            source = (root / path).read_text()
            assert source.count(current) == 1
            original[str(path)] = source
            broken[str(path)] = source.replace(current, stale)
            (root / path).write_text(broken[str(path)])
            run_spec(root, name, "switch" if history else path, setting)
            (root / path).write_text(source)
            print("Missing locator reproduced")
        edits = inspect_project(repo, udid, broken, setting, history)
        if faults:
            repaired = validate_edits(original, broken, edits, lambda a, b: check_lookup(a, b, predicate))
            for path, source in repaired.items():
                (root / path).write_text(source)
        print("Review accepted")
        run_spec(root, name, setting=setting)
        print("Standalone test passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("repo", type=Path)
    parser.add_argument("udid")
    cases = parser.add_mutually_exclusive_group()
    cases.add_argument("--multi", action="store_true")
    cases.add_argument("--history", choices=["motion", "transparency", "passing"])
    args = parser.parse_args()
    evaluate(args.repo.resolve(), args.udid, args.multi, args.history)
