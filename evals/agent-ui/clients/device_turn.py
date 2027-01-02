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
    result = subprocess.run(args, stdout=subprocess.PIPE, text=True, stderr=subprocess.DEVNULL)
    if result.returncode == 2:
        reason = result.stdout.strip()
        allowed = {"tool", "action", "verification", "snapshot", "target", "discovery", "observation", "outcome"}
        reject(reason if reason in allowed else "evidence")
    if result.returncode:
        # CalledProcessError includes the session ID and test source in argv.
        raise RuntimeError(f"{scenario} failed with exit code {result.returncode}")
    return json.loads(result.stdout)
