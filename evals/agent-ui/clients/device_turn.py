"""Run a constrained authoring turn on a borrowed Appium session."""
import json
import subprocess
from pathlib import Path

from repository import reject


def generate_test(scenario, session_id, url, previous=None, *, checkout=None):
    turn = Path(__file__).resolve().parents[1] / "device-turn.mjs"
    args = ["node", turn, scenario, session_id, url]
    if checkout is not None:
        args.extend(["", checkout])
    elif previous is not None:
        args.append(previous)
    diagnostic = checkout is not None or scenario in ("markor", "calculator", "calendarDisplay", "liveDisplay", "sum", "androidSum")
    result = subprocess.run(args, stdout=subprocess.PIPE, text=True,
                            stderr=subprocess.DEVNULL if diagnostic else None)
    if diagnostic and result.returncode == 2:
        reject("evidence")
    if result.returncode:
        # CalledProcessError includes the session ID and test source in argv.
        raise RuntimeError(f"{scenario} failed with exit code {result.returncode}")
    return json.loads(result.stdout)
