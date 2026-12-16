"""Alternate the full and focused compact catalogs on an isolated native device."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "android-agent-ab"))
import run
import workflows

CASES = ("launch-favorite", "pin", "pin-rejected")


def documents(args):
    container = subprocess.check_output(["xcrun", "simctl", "get_app_container", args.serial, workflows.BUNDLE, "data"],
                                        text=True).strip()
    return Path(container) / "Documents"


def set_rejection(args, active):
    if args.platform == "ios":
        flag = documents(args) / "reject-pin"
        if active:
            flag.touch()
        else:
            flag.unlink(missing_ok=True)
    else:
        workflows.adb(args, "run-as", workflows.BUNDLE, "mkdir", "-p", "files")
        op = ["touch"] if active else ["rm", "-f"]
        workflows.adb(args, "run-as", workflows.BUNDLE, *op, "files/reject-pin")


def prepare(args):
    set_rejection(args, args.reject_pin)
    if args.cold_start and args.platform == "ios":
        # No WDA session exists yet. Launch once to reset the app's oracle, then stop it.
        state_file = documents(args) / "state.json"
        state_file.unlink(missing_ok=True)
        subprocess.run(["xcrun", "simctl", "launch", "--terminate-running-process", args.serial, workflows.BUNDLE], check=True)
        for _ in range(30):
            if state_file.exists() and workflows.state(args) == workflows.INITIAL:
                break
            time.sleep(.2)
        else:
            raise RuntimeError("Fixture did not reset before cold start")
        subprocess.run(["xcrun", "simctl", "terminate", args.serial, workflows.BUNDLE], check=True)
    else:
        workflows.prepare(args)
        if args.cold_start:
            workflows.adb(args, "am", "force-stop", workflows.BUNDLE)


def created_and_activated(events):
    created = False
    for event in events:
        item = event.get("item", {})
        if event["type"] != "item.completed" or item.get("type") != "mcp_tool_call":
            continue
        result = item.get("result")
        if not result or result.get("isError"):
            continue
        step = (item["tool"], item["arguments"].get("action"))
        if step == ("appium_session_management", "create"):
            created = True
        if created and step == ("appium_app_lifecycle", "activate"):
            return True
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", choices=("ios", "android"), required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--wda-port", type=int, default=19973)
    parser.add_argument("--pairs", type=int, default=4)
    parser.add_argument("--model", default="gpt-6.2-sol")
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.pairs < 1:
        parser.error("pairs must be positive")
    run.validate_device(parser, args)
    args.suite = "workflows"
    args.output.mkdir(parents=True)
    with (args.output / "results.jsonl").open("x") as out:
        for pair in range(1, args.pairs + 1):
            for index, case in enumerate(CASES):
                arms = ("compact", "focused") if (pair + index) % 2 else ("focused", "compact")
                args.cold_start = case == "launch-favorite"
                args.reject_pin = case == "pin-rejected"
                for arm in arms:
                    directory = args.output / f"{pair}-{case}-{arm}"
                    intro = None
                    if args.cold_start:
                        caps = {"appium:udid": args.serial, "appium:noReset": True}
                        if args.platform == "ios":
                            caps["appium:webDriverAgentUrl"] = f"http://127.0.0.1:{args.wda_port}"
                        intro = (f"The {args.platform} test device has already been selected and prepared. "
                                 f"No session exists. Create an embedded {args.platform} session using these capabilities: "
                                 f"{json.dumps(caps)}. Then activate the installed app {workflows.BUNDLE}. "
                                 "Use only Appium MCP tools, with no shell commands. Task: ")
                    task = "double" if args.cold_start else "pin"
                    try:
                        row = run.attempt(args, task, arm, pair, directory, prepare_workflow=prepare, prompt_intro=intro)
                    finally:
                        if args.reject_pin:
                            set_rejection(args, False)
                    if args.cold_start:
                        events = map(json.loads, (directory / "events.jsonl").read_text().splitlines())
                        row["created_and_activated"] = created_and_activated(events)
                        row["passed"] = row["passed"] and row["created_and_activated"]
                    if args.reject_pin:
                        row["rejection_exercised"] = workflows.state(args) == {**workflows.INITIAL, "rejectedPin": "Route 3"}
                    row["task"] = case
                    print(json.dumps(row), file=out, flush=True)
                    print(pair, case, arm, row["passed"], row["seconds"], flush=True)


if __name__ == "__main__":
    main()
