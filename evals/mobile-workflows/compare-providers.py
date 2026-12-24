"""Run two native workflows with standard Appium, compact Appium and agent-device on one simulator or emulator."""
import argparse
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "android-agent-ab"))
import run
import workflows


@contextmanager
def ready_process(command, log, marker, env, stop_signal, timeout=120):
    with log.open("w") as out:
        proc = subprocess.Popen(command, env=env, stdout=out, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + timeout
            while marker not in log.read_text(errors="replace"):
                if proc.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError(f"Process failed to become ready, see {log}")
                time.sleep(.25)
            yield
        finally:
            proc.send_signal(stop_signal)
            try:
                proc.wait(timeout=30)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


@contextmanager
def agent_device_session(cli, env, platform, launch):
    """Own the iOS daemon, including any runner retained after session close."""
    private_state = tempfile.TemporaryDirectory(prefix="ios-agent-device-") if platform == "ios" else nullcontext()
    with private_state as state:
        if state:
            env = dict(env, AGENT_DEVICE_STATE_DIR=state)
        try:
            opened = subprocess.check_output([cli, *launch, "--json"], env=env, timeout=120)
            try:
                yield env, opened
            finally:
                subprocess.run([cli, "close"], env=env, check=True, timeout=90, stdout=subprocess.DEVNULL)
        finally:
            if state:
                # close alone can leave a runner alive and delay later XCTest taps.
                subprocess.run([cli, "daemon", "stop", "--clean", "--state-dir", state],
                               env=env, check=True, timeout=60, stdout=subprocess.DEVNULL)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--platform", choices=("android", "ios"), required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--wda-port", type=int)
    p.add_argument("--port", type=int, required=True)
    p.add_argument("--agent-device", type=Path, required=True)
    p.add_argument("--wda-build", type=Path, help="WDA build-for-testing derived data directory")
    p.add_argument("--model", default="gpt-6.2-sol")
    p.add_argument("--timeout", type=int, default=180)
    p.add_argument("--output", type=Path, required=True)
    args = p.parse_args()
    args.suite = "workflows"
    if args.platform == "ios" and (not args.wda_port or not args.wda_build):
        p.error("iOS requires --wda-port and --wda-build")
    run.validate_device(p, args)
    args.output.mkdir(parents=True)
    cli = str(args.agent_device.resolve())
    env = dict(os.environ, AGENT_DEVICE_SESSION="provider-eval-" + args.platform,
               AGENT_DEVICE_STATE_DIR=str((args.output / "agent-device-state").resolve()))

    def device(env, *command):
        return json.loads(subprocess.check_output([cli, *command, "--json"], env=env, timeout=120))["data"]

    def probe(env):
        snap = device(env, "snapshot")
        stats = snap.get("snapshotDiagnostics", {}).get("stats", {})
        return {"backends": stats.get("backends", {}), "viewport": snap.get("viewport"),
                "root": snap["nodes"][0].get("rect"), "warnings": snap.get("warnings", [])}, {
                    n.get(key) for n in snap["nodes"] for key in ("label", "text", "value")}

    @contextmanager
    def start(arm, args, directory):
        if arm != "agent-device":
            if args.platform == "android":
                with run.server(arm, args, directory):
                    yield
                return
            project = HERE.parents[1] / "node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent/WebDriverAgent.xcodeproj"
            wda = ["xcodebuild", "-project", str(project), "-scheme", "WebDriverAgentRunner",
                   "-destination", "id=" + args.serial, "-derivedDataPath", str(args.wda_build.resolve()),
                   "-parallel-testing-enabled", "NO", "test-without-building"]
            with ready_process(wda, directory / "wda.log", f":{args.wda_port}<-ServerURLHere",
                               dict(os.environ, USE_PORT=str(args.wda_port)), signal.SIGINT):
                with run.server(arm, args, directory):
                    yield
            return
        selector = "--udid" if args.platform == "ios" else "--serial"
        activity = ["--activity", workflows.BUNDLE + "/.WorkflowActivity"] if args.platform == "android" else []
        launch = ["open", workflows.BUNDLE, "--relaunch", "--platform", args.platform, selector, args.serial, *activity]
        with agent_device_session(cli, env, args.platform, launch) as (session_env, opened):
            before, labels = probe(session_env)
            if not {"City search", "Routes", "Travel pass"} <= labels:
                raise RuntimeError("Expected the fixture home screen")
            if args.platform == "ios":
                initial = json.loads(opened)["data"]["snapshot"]["snapshotDiagnostics"]["stats"]["backends"]
                if (before["backends"].get("simulator-ax-bridge", 0) != initial.get("simulator-ax-bridge", 0) + 1
                        or before["warnings"] or before["root"] != {"x": 0, "y": 0, **before["viewport"]}):
                    raise RuntimeError("Expected a full-screen simulator AX snapshot")
            with ready_process(["node", str(HERE / "agent-device-bridge.mjs"), cli, args.serial,
                                str(args.port), args.platform],
                               directory / "server.log", "AGENT_AB_READY", session_env, signal.SIGTERM):
                yield
            after, _ = probe(session_env)
            (directory / "producer.json").write_text(json.dumps({"before": before, "after": after}))

    def check_device(args):
        if workflows.state(args) != workflows.INITIAL:
            raise RuntimeError("Expected fresh fixture preferences")

    with (args.output / "results.jsonl").open("x") as results:
        for pair in (1, 2):
            for task, forward in (("double", ("existing", "compact", "agent-device")),
                                  ("search", ("compact", "agent-device", "existing"))):
                for arm in forward if pair == 1 else reversed(forward):
                    directory = args.output / f"{pair}-{task}-{arm}"
                    row = run.attempt(args, task, arm, pair, directory, start_server=start, provider="MCP",
                                      prepare_workflow=check_device if arm == "agent-device" else workflows.prepare)
                    if arm == "agent-device":
                        row["producer"] = json.loads((directory / "producer.json").read_text())
                    print(json.dumps(row), file=results, flush=True)
                    print(pair, task, arm, row["passed"], row["seconds"], flush=True)


if __name__ == "__main__":
    main()
