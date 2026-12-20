"""Five-provider Travel benchmark. See evals/README.md for setup and timing."""
import argparse
from contextlib import contextmanager, nullcontext
import hashlib
import importlib
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import tempfile
import time

import ios_timing

providers = importlib.import_module("compare-providers")
run, workflows, HERE = providers.run, providers.workflows, providers.HERE
ARMS = ["existing", "refs", "focused", "agent-device", "argent"]
REFS = {"appium_agent_" + t for t in ("snapshot", "actions", "scroll")}
FOCUSED = REFS | {"appium_" + t for t in
                  "alert mobile_keyboard screenshot session_management app_lifecycle context get_page_source find_element gesture perform_actions".split()}


def discover(arm, port, directory, *, ios_text_input=False):
    focused = FOCUSED | ({"appium_agent_type"} if ios_text_input else set())
    raw = subprocess.check_output(["node", HERE / "discover.mjs", f"http://127.0.0.1:{port}/mcp"], timeout=60)
    catalog = json.loads(raw)
    tools = catalog["tools"]
    names = {t["name"] for t in tools}
    if (not names or len(names) != len(tools) or not all(t["inputSchema"] for t in tools)
            or (arm == "existing" and (names & REFS or "appium_get_page_source" not in names))
            or (arm == "refs" and names != REFS) or (arm == "focused" and names != focused)
            or (arm == "argent" and not {"gesture-tap", "describe"} <= names)
            or (arm == "agent-device" and not {"snapshot", "click"} <= names)):
        raise ValueError(f"Unexpected {arm} discovery: {sorted(names)}")
    data = json.dumps(tools, ensure_ascii=False, separators=(",", ":")).encode()
    (directory / "tools.json").write_bytes(data)
    return dict(tool_count=len(names), tool_bytes=len(data), catalog_sha256=hashlib.sha256(data).hexdigest())


def wda_process(args, directory):
    project = HERE.parents[1] / "node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent/WebDriverAgent.xcodeproj"
    command = ["xcodebuild", "-project", project, "-scheme", "WebDriverAgentRunner",
               "-destination", "id=" + args.serial, "-derivedDataPath", args.wda_build.resolve(),
               "-parallel-testing-enabled", "NO", "test-without-building"]
    return providers.ready_process(command, directory / "wda.log", f":{args.wda_port}<-ServerURLHere",
                                   dict(os.environ, USE_PORT=str(args.wda_port)), signal.SIGINT)


@contextmanager
def parallel_wda(args, directory):
    """Only for a just-rebooted dedicated simulator with the pinned runner."""
    if not (args.platform == "ios" and args.wda_app and args.reboot_ios_before_attempt):
        raise ValueError("Parallel WDA requires a rebooted dedicated simulator and --wda-app")
    runner = "com.facebook.WebDriverAgentRunner.xctrunner"
    port = str(args.wda_port)
    mjpeg = os.environ.get("MJPEG_SERVER_PORT", "9100")
    for number in (port, mjpeg):
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(("127.0.0.1", int(number)))
            sock.listen(1)
    env = dict(os.environ, SIMCTL_CHILD_USE_PORT=port, SIMCTL_CHILD_USE_IP="127.0.0.1",
               SIMCTL_CHILD_MJPEG_SERVER_PORT=mjpeg)
    with (directory / "launch.log").open("w") as log:
        proc = subprocess.Popen(["xcrun", "simctl", "launch", args.serial, runner],
                                stdout=log, stderr=subprocess.STDOUT, env=env)
        try:
            yield
        finally:
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            if proc.returncode == 0:
                subprocess.run(["xcrun", "simctl", "terminate", args.serial, runner],
                               capture_output=True, timeout=20)


@contextmanager
def backend(arm, args, directory):
    ios = args.platform == "ios"
    bundle = getattr(args, "bundle", workflows.BUNDLE)
    if arm in ("argent", "agent-device"):
        cli = str(getattr(args, arm.replace("-", "_")).resolve())
        env = dict(os.environ, AGENT_DEVICE_SESSION="travel-" + args.platform,
                   AGENT_DEVICE_STATE_DIR=str(args.state / "ad"), ARGENT_HOME_DIR=str(args.state / "ar"))
        if arm == "agent-device":
            selector = ["--udid" if ios else "--serial", args.serial]
            activity = [] if ios else ["--activity", bundle + getattr(args, "activity", "/.WorkflowActivity")]
            launch = ["open", bundle, "--relaunch", "--platform", args.platform, *selector, *activity]
            session = providers.agent_device_session(cli, env, args.platform, launch)
        else:
            session = nullcontext((env, None))
        with session as (session_env, _):
            with providers.ready_process(["node", HERE / "agent-device-bridge.mjs", cli, args.serial,
                                          str(args.port), args.platform, arm, bundle], directory / "server.log",
                                         "AGENT_AB_READY", session_env, signal.SIGTERM):
                yield
    elif ios and getattr(args, "parallel_wda", False):
        with parallel_wda(args, directory), run.server(arm, args, directory):
            yield
    elif ios and not getattr(args, "wda_app", None):
        with wda_process(args, directory):
            with run.server(arm, args, directory):
                yield
    else:
        with run.server(arm, args, directory):
            yield


def reset(args):
    if args.platform == "android":
        workflows.prepare(args)
        return
    sim = ["xcrun", "simctl"]
    container = subprocess.check_output([*sim, "get_app_container", args.serial, workflows.BUNDLE, "data"],
                                        text=True).strip()
    target = Path(container) / "Documents/state.json"
    target.unlink(missing_ok=True)
    subprocess.run([*sim, "launch", "--terminate-running-process", args.serial, workflows.BUNDLE],
                   timeout=30, check=True, stdout=subprocess.DEVNULL)
    for _ in range(50):
        if target.exists() and workflows.state(args) == workflows.INITIAL:
            return
        time.sleep(.2)
    raise RuntimeError("No fresh iOS state")


def measure(args, task, arm, pair):
    directory = args.output / f"{pair}-{task}-{arm}"
    info = {}

    info.update(ios_timing.prepare(args))
    info.update(ios_timing.prepare_wda(args, arm))
    since = time.monotonic()

    @contextmanager
    def start(arm, args, directory):
        start_time = time.monotonic()
        with backend(arm, args, directory):
            info.update(discover(arm, args.port, directory))
            info["startup_seconds"] = round(time.monotonic() - start_time, 3)
            yield
            info["state"] = workflows.state(args)

    intro = (f"Travel preferences ({workflows.BUNDLE}) is open on the active {args.platform} device "
             f"{args.serial}. Use only the available MCP UI tools on this device and app. "
             "Choose the tools yourself. Task: ")
    row = run.attempt(args, task, arm, pair, directory, start_server=start,
                      prepare_workflow=reset, prompt_intro=intro)
    if args.platform == "ios":
        info["touch_timeouts"] = ios_timing.touch_timeouts(args.serial, since)
        if arm not in ("agent-device", "argent"):
            info["ios_timing"] = getattr(args, "ios_timing", "default")
    return dict(row, platform=args.platform, **info)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--platform", choices=["ios", "android"], required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--port", type=int, required=True)
    p.add_argument("--wda-port", type=int, default=19782)
    p.add_argument("--agent-device", type=Path, required=True)
    p.add_argument("--argent", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--repeats", type=int, default=2)
    p.add_argument("--task", choices=workflows.TASKS, action="append")
    p.add_argument("--model", default="gpt-6.2-sol")
    p.add_argument("--timeout", type=int, default=150)
    ios_timing.options(p, ARMS)
    args = p.parse_args()
    ios_timing.validate(p, args)
    args.suite = "workflows"
    if args.repeats < 1 or (args.platform == "ios" and not (args.wda_app or args.wda_build)):
        p.error("positive repeats and iOS --wda-app or --wda-build required")
    run.validate_device(p, args)
    args.output.mkdir(parents=True)
    with tempfile.TemporaryDirectory() as tmp, (args.output / "results.jsonl").open("x") as out:
        args.state = Path(tmp)
        for repeat in range(args.repeats):
            for index, task in enumerate(args.task or workflows.TASKS):
                for arm in run.arm_order(args.arms, repeat, index):
                    print(repeat + 1, task, arm, flush=True)
                    row = measure(args, task, arm, repeat + 1)
                    print(json.dumps(row), file=out, flush=True)
                    print(row["passed"], row["seconds"], row["calls"], flush=True)


if __name__ == "__main__":
    main()
