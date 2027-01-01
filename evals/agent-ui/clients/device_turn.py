"""Run a constrained authoring turn on a borrowed Appium session."""
import json
import subprocess
from pathlib import Path


def generate_test(script, session_id, url, previous=None):
    turn = Path(__file__).resolve().parents[1] / script
    args = ["node", turn, session_id, url]
    if previous is not None:
        args.append(previous)
    return json.loads(subprocess.check_output(args, text=True))
