"""Reproduce a historical Motion lookup failure in a pinned WebdriverIO spec."""
import json
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from device_turn import generate_test
from ios_releases import verify_build
from ios_settings import URL, opened

REVISION = "bd36d4f7f5c048db067ffb6c2a32a6eca21ca4f4"
SPEC = Path("test/functional/device/accessibility-e2e.spec.ts")
OLD = "type == 'XCUIElementTypeCell' AND name IN {'Reduce Motion', 'Motion'}"
LABEL = 'type == "XCUIElementTypeCell" AND label == "Motion"'
CURRENT = OLD[:-1] + ", 'MOTION_TITLE'}"


def prepare(repo, root):
    # Use only tracked files from the pinned revision, never the user's working tree.
    archive = root / "source.tar"
    subprocess.run(["git", "-C", repo, "archive", "-o", archive, REVISION], check=True)
    subprocess.run(["tar", "-xf", archive], cwd=root, check=True)
    (root / "node_modules").symlink_to(repo / "node_modules", target_is_directory=True)
    config = {"extends": "./tsconfig.json", "include": [str(SPEC)],
              "compilerOptions": {"composite": False, "rootDir": "."}}
    (root / "tsconfig.eval.json").write_text(json.dumps(config))


def run_spec(root, name, broken=False):
    subprocess.run(["node_modules/.bin/tsc", "-p", "tsconfig.eval.json"], cwd=root, check=True)
    env = dict(os.environ, PLATFORM_VERSION="26.5", DEVICE_NAME=name,
               APPIUM_TEST_SERVER_HOST="127.0.0.1", APPIUM_TEST_SERVER_PORT="4579")
    result = subprocess.run(
        ["node", "--test", "--test-reporter=tap", "--test-name-pattern=should enable reduce motion",
         Path("build") / SPEC.with_suffix(".js")],
        env=env, cwd=root, capture_output=True, text=True, timeout=360,
    )
    lines = result.stdout.splitlines()
    assert "# tests 1" in lines
    if broken:
        assert result.returncode == 1 and "# fail 1" in lines
        for line in lines:
            if "error:" in line and OLD in line and "still not existing" in line:
                return line.strip()
        raise AssertionError("Expected a timeout for the historical Motion predicate")
    assert result.returncode == 0 and "# pass 1" in lines


def evaluate(repo, udid):
    name = verify_build(udid, "1353.5.5")
    with TemporaryDirectory() as folder:
        root = Path(folder)
        prepare(repo, root)
        path = root / SPEC
        original = path.read_text()
        assert original.count(CURRENT) == 1
        run_spec(root, name)
        print("Upstream test passed")
        broken = original.replace(CURRENT, OLD)
        path.write_text(broken)
        error = run_spec(root, name, broken=True)
        print("Historical predicate timed out")
        with opened(udid) as driver:
            driver.find_element("accessibility id", "com.apple.settings.accessibility").click()
            matches = driver.find_elements("-ios predicate string", CURRENT)
            assert len(matches) == 1
            assert matches == driver.find_elements("-ios predicate string", LABEL)
            driver.implicitly_wait(0)
            proposal = generate_test("project-turn.mjs", driver.session_id, URL, error + "\n" + broken)
        assert proposal["locator"] == {"strategy": "accessibility id", "selector": "MOTION_TITLE"}
        repaired = broken.replace(OLD, proposal["predicate"])
        if repaired != original:
            raise ValueError("Repair must restore the exact upstream predicate")
        path.write_text(repaired)
        run_spec(root, name)
        print("Repaired WebdriverIO test passed")


if __name__ == "__main__":
    repo, udid = sys.argv[1:]
    evaluate(Path(repo).resolve(), udid)
