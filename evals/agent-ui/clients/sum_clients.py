"""Run bounded native client statements on a fresh Calculator session."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

from android_device import URL, verify_release
from calculator import PACKAGE, PREFIX
from device_turn import generate_test
from display_authoring import prepared
from repository import reject

BUTTON = PREFIX + "btn_equals"
ANSWER = PREFIX + "result"
STALE = PREFIX + "old_sum"
FILES = {"wdio": "sum.cjs", "ruby": "sum.rb", "java": "Sum.java"}


def statements(language, button="BUTTON_ID", answer="RESULT_ID"):
    source = Path(__file__).with_name(FILES[language]).read_text()
    block = source.split("BEGIN TEST\n")[1].splitlines()[:2]
    return "\n".join(block).replace("BUTTON_ID", button).replace("RESULT_ID", answer)


def run_client(language, device, proposed, missing=False):
    # Only the two trusted identifiers can vary. Never execute arbitrary agent output.
    def lines(code):
        return [line.strip() for line in code.strip().splitlines()]

    answer = STALE if missing else ANSWER
    if lines(proposed) != lines(statements(language, BUTTON, answer)):
        reject("syntax")
    if not missing:
        print("Review accepted")
    file = FILES[language]
    source = Path(__file__).with_name(file).read_text()
    command = {"wdio": "node", "ruby": os.environ.get("RUBY", "ruby"), "java": "java"}[language]
    with tempfile.TemporaryDirectory() as root:
        path = Path(root) / file
        path.write_text(source.replace("BUTTON_ID", BUTTON).replace("RESULT_ID", answer))
        run = subprocess.run([command, path, device], capture_output=True, timeout=120)
        if run.returncode != (42 if missing else 0):
            raise RuntimeError(f"{language} client exited with {run.returncode}")


def evaluate(device, language, repair):
    print("Starting setup")
    verify_release(device, PACKAGE, "1.3.0", 9)
    old = statements(language, BUTTON, STALE) if repair else None
    if old:
        run_client(language, device, old, missing=True)
        print("Missing locator reproduced")
    with prepared(device, "androidSum") as driver:
        print("Agent ready")
        template = statements(language)
        result = generate_test("nativeClient", driver.session_id, URL, json.dumps([language, template, old]))
        if driver.find_element("id", ANSWER).text != "5":
            reject("outcome")
        print("Display matched")
    run_client(language, device, result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("device")
    parser.add_argument("language", choices=FILES)
    parser.add_argument("--repair", action="store_true")
    evaluate(**vars(parser.parse_args()))
