"""Run a constrained authoring turn on a borrowed Appium session."""
import json
import subprocess
from pathlib import Path


def generate_test(scenario, session_id, url, previous=None):
    turn = Path(__file__).resolve().parents[1] / "device-turn.mjs"
    args = ["node", turn, scenario, session_id, url]
    if previous is not None:
        args.append(previous)
    result = subprocess.run(args, stdout=subprocess.PIPE, text=True)
    if result.returncode:
        # CalledProcessError includes the session ID and test source in argv.
        raise RuntimeError(f"{scenario} failed with exit code {result.returncode}")
    return json.loads(result.stdout)
