"""Paired first-attempt Codex runs on an Android emulator or iOS simulator (stdlib only)."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import time

import workflows

HERE = Path(__file__).resolve().parent
TASKS = {
    "timeout": ("DISPLAY_SETTINGS", "system", "screen_off_timeout", "30000", "120000",
                "Set the screen timeout to two minutes."),
    "timezone": ("DATE_SETTINGS", "global", "auto_time_zone", "1", "0",
                 "Turn off automatic time zone selection. Leave automatic date and time enabled."),
    "name": ("DEVICE_INFO_SETTINGS", "global", "device_name", "AB-Pixel", "Cedar Lab",
             'Change the device name to "Cedar Lab" and confirm the change.'),
}
PROMPT = ("An Android emulator session is already active in the Settings app. "
          "Complete the task using only the available Appium MCP UI tools. "
          "Choose the tools yourself. Do not use shell commands or a different session. Task: ")


IOS_INITIAL = {"timeout": "30 seconds", "timezone": "on", "time": "on", "name": "AB-iPhone"}


def ios_passed(task, state):
    target = {"timeout": "2 minutes", "timezone": "off", "name": "Cedar Lab"}[task]
    return state == {**IOS_INITIAL, task: target}


def ios_state(serial):
    container = subprocess.check_output(
        ["xcrun", "simctl", "get_app_container", serial, "io.appium.mcp.AgentABFixture", "data"],
        text=True, timeout=30).strip()
    return json.loads((Path(container) / "Documents" / "ab-state.json").read_text())


def adb(serial, *args):
    return subprocess.check_output(["adb", "-s", serial, "shell", *args],
                                   text=True, timeout=30).strip()


def setting(serial, table, key):
    return adb(serial, "settings", "get", table, key)


def prepare(serial, task):
    for _, table, key, initial, _, _ in TASKS.values():
        adb(serial, "settings", "put", table, key, initial)
        if setting(serial, table, key) != initial:
            raise RuntimeError(f"Could not reset {key}")
    adb(serial, "settings", "put", "global", "auto_time", "1")
    adb(serial, "svc", "power", "stayon", "true")
    adb(serial, "input", "keyevent", "KEYCODE_WAKEUP")
    adb(serial, "wm", "dismiss-keyguard")
    adb(serial, "am", "force-stop", "com.android.settings")
    launch = adb(serial, "am", "start", "-W", "-a", "android.settings." + TASKS[task][0])
    if "Status: ok" not in launch or "com.android.settings/" not in launch:
        raise RuntimeError(f"Unexpected start activity: {launch}")
    time.sleep(1)


@contextmanager
def server(arm, args, directory):
    log = directory / "server.log"
    env = dict(os.environ, NO_UI="true", APPIUM_MCP_EVIDENCE="false",
               APPIUM_MCP_OTEL_ENABLED="false", APPIUM_MCP_ON_CLIENT_DISCONNECT="skip")
    env["EVAL_IOS_STARTUP"] = getattr(args, "ios_startup", "default")
    env["EVAL_IOS_TYPING"] = str(getattr(args, "ios_typing_frequency", None) or "")
    env["EVAL_IOS_INPUT_REFS"] = "1" if getattr(args, "ios_input_refs", False) else "0"
    env["EVAL_IOS_TEXT"] = "1" if getattr(args, "ios_text_input", False) else "0"
    env["EVAL_OBSERVE_GESTURES"] = "1" if getattr(args, "observe_gestures", False) else "0"
    env["EVAL_PARALLEL_WDA"] = "1" if getattr(args, "parallel_wda", False) else "0"
    env["EVAL_PREINSTALLED_WDA"] = "1" if getattr(args, "wda_app", None) else "0"
    env["EVAL_IOS_TIMING"] = getattr(args, "ios_timing", "default")
    if getattr(args, "bundle", None):
        env["EVAL_BUNDLE"] = args.bundle
    if getattr(args, "compare_hold_duration", False):
        env["APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD"] = "true" if args.short_hold else "false"
    with log.open("w") as output:
        proc = subprocess.Popen(["node", str(HERE / "server.mjs"), arm, args.serial, str(args.port),
                                 args.platform, str(args.wda_port), "cold-workflow" if getattr(args, "cold_start", False) else getattr(args, "suite", "settings")],
                                env=env, stdout=output, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 100
            while "AGENT_AB_READY" not in log.read_text(errors="replace"):
                if proc.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError(f"MCP server startup failed. See {log}")
                time.sleep(.25)
            yield
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def read_events(path, timed_out):
    # SIGKILL can interrupt a large JSON write, even in the middle of a UTF-8
    # character. Keep the fragment separately so later exporters can read JSONL.
    data = path.read_bytes()
    if timed_out and data and not data.endswith(b"\n"):
        offset = data.rfind(b"\n") + 1
        try:
            json.loads(data[offset:])
        except (json.JSONDecodeError, UnicodeDecodeError):
            path.with_suffix(".partial").write_bytes(data[offset:])
            data = data[:offset]
            path.write_bytes(data)
    return [json.loads(line) for line in data.split(b"\n") if line]


def score_events(events):
    turns = [e for e in events if e.get("type") == "turn.completed"]
    items = [e["item"] for e in events if e.get("type") == "item.completed"]
    calls = [i for i in items if i["type"] == "mcp_tool_call"]
    outside = [i["type"] for i in items if i["type"] not in
               ("mcp_tool_call", "agent_message", "reasoning", "plan", "todo_list")]
    clean = (len(turns) == 1 and bool(calls) and not outside
             and all(i.get("server") == "appium" for i in calls)
             and not any(e.get("type") == "turn.failed" for e in events))
    usage = turns[0].get("usage") if len(turns) == 1 else None
    return clean, [i["tool"] for i in calls], usage


def attempt(args, task, arm, pair, directory, *, start_server=server, prepare_workflow=workflows.prepare,
            provider="Appium MCP", prompt_intro=None, task_prompt=None, verify=workflows.passed):
    directory.mkdir()
    workflow = getattr(args, "suite", "settings") == "workflows"
    with start_server(arm, args, directory), tempfile.TemporaryDirectory() as cwd:
        if workflow:
            prepare_workflow(args)
            intro = (f"An {args.platform} session is already active in Travel preferences. "
                     f"Complete the task using only the available {provider} UI tools. "
                     "Choose the tools yourself. Do not use shell commands or a different session. Task: ")
        elif args.platform == "ios":
            if ios_state(args.serial) != IOS_INITIAL:
                raise RuntimeError("Fixture did not launch with its initial state")
            intro = PROMPT.replace("An Android emulator session is already active in the Settings app.",
                                   "An iOS simulator session is already active in the Device Settings test app.")
        else:
            prepare(args.serial, task)
            intro = PROMPT
        cmd = ["codex", "exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules",
               "--skip-git-repo-check", "--sandbox", "read-only", "--disable", "shell_tool",
               "--disable", "unified_exec", "--disable", "plugins", "-C", cwd, "-m", args.model,
               "-c", 'model_reasoning_effort="low"', "-c", 'forced_login_method="chatgpt"',
               "-c", f'mcp_servers.appium.url="http://127.0.0.1:{args.port}/mcp"',
               "-c", "mcp_servers.appium.required=true",
               "-c", 'mcp_servers.appium.default_tools_approval_mode="approve"',
               (prompt_intro or intro) + (task_prompt or (workflows.TASKS[task][0] if workflow else TASKS[task][-1]))]
        env = os.environ.copy()
        for name in ("OPENAI_API_KEY", "CODEX_API_KEY"):
            env.pop(name, None)
        event_file = directory / "events.jsonl"
        with event_file.open("w") as out, (directory / "stderr.log").open("w") as err:
            start = time.monotonic()
            proc = subprocess.Popen(cmd, env=env, stdout=out, stderr=err, stdin=subprocess.DEVNULL,
                                    start_new_session=True)
            timed_out = False
            try:
                proc.wait(timeout=args.timeout)
            except subprocess.TimeoutExpired:
                timed_out = True
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()
            elapsed = time.monotonic() - start
        events = read_events(event_file, timed_out)
        clean, calls, usage = score_events(events)
        if workflow:
            achieved = verify(args, task)
        elif args.platform == "ios":
            achieved = ios_passed(task, ios_state(args.serial))
        else:
            _, table, key, _, target, _ = TASKS[task]
            achieved = setting(args.serial, table, key) == target
            if task == "timezone":
                achieved = achieved and setting(args.serial, "global", "auto_time") == "1"
        return dict(pair=pair, task=task, arm=arm, model=args.model,
                    passed=achieved and clean and not timed_out and proc.returncode == 0, oracle=achieved,
                    clean=clean, timed_out=timed_out, exit_code=proc.returncode,
                    seconds=round(elapsed, 3), calls=calls, usage=usage,
                    total_tokens=usage["input_tokens"] + usage["output_tokens"] if usage else None)


def validate_device(parser, args):
    if args.platform == "ios":
        devices = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "booted", "-j"]))
        if not any(d["udid"] == args.serial for runtime, group in devices["devices"].items()
                   if ".iOS-" in runtime for d in group):
            parser.error("Select a booted iOS simulator UDID")
    elif not re.fullmatch(r"emulator-\d+", args.serial) or adb(args.serial, "getprop", "ro.kernel.qemu") != "1":
        parser.error("Select a disposable Android emulator serial")


def arm_order(arms, repeat, index):
    # Rotate the first arm across tasks, then reverse each task on the second pass.
    offset = index % len(arms)
    order = arms[offset:] + arms[:offset]
    return order[::-1] if repeat % 2 else order


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", choices=("settings", "workflows"), default="settings")
    parser.add_argument("--arms", nargs="+", default=["existing", "experimental"],
                        choices=["existing", "experimental", "compact", "focused", "off", "refs", "auto"],
                        help="Compare these catalogs on each task (for example: off refs auto).")
    parser.add_argument("--task", action="append", help="Run only these tasks from the selected suite")
    parser.add_argument("--platform", choices=("android", "ios"), default="android")
    parser.add_argument("--wda-port", type=int, default=18263)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--model", default="gpt-6.2-sol")
    parser.add_argument("--repeats", type=int, default=2)
    parser.add_argument("--port", type=int, default=18491)
    parser.add_argument("--timeout", type=int, default=180)
    args = parser.parse_args()
    if len(set(args.arms)) != len(args.arms):
        parser.error("Duplicate arm")
    validate_device(parser, args)
    if args.repeats < 1:
        parser.error("repeats must be positive")
    tasks = workflows.TASKS if args.suite == "workflows" else TASKS
    if args.task and any(task not in tasks for task in args.task):
        parser.error("Unknown task for selected suite")
    args.output.mkdir(parents=True, exist_ok=False)
    with (args.output / "results.jsonl").open("w") as results:
        for repeat in range(args.repeats):
            for index, task in enumerate(args.task or tasks):
                for arm in arm_order(args.arms, repeat, index):
                    run = f"{repeat+1}-{task}-{arm}"
                    print(f"Starting {run}", flush=True)
                    row = attempt(args, task, arm, repeat+1, args.output / run)
                    print(json.dumps(row), file=results, flush=True)
                    print(run, row["passed"], row["seconds"], row["total_tokens"], flush=True)


if __name__ == "__main__":
    main()
