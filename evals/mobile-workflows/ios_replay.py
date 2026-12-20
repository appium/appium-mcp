"""Diagnostic Joplin replay on a disposable simulator, outside autonomous scoring."""
import argparse
from contextlib import nullcontext
import json
from pathlib import Path
import subprocess
import time

import benchmark
import ios_timing
from real_apps import Joplin, launch, notes, stop


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--wda-port", type=int, required=True)
    wda = parser.add_mutually_exclusive_group(required=True)
    wda.add_argument("--wda-build", type=Path, help="Run the original idle/cool-off replay on a shared WDA")
    wda.add_argument("--wda-app", type=Path, help="Compare startup caps with fresh simulator boots and a preinstalled WDA")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--compare-parallel", action="store_true",
                        help="Compare lean serial and parallel preinstalled runner startup")
    args = parser.parse_args()
    if args.compare_parallel and not args.wda_app:
        parser.error("--compare-parallel requires --wda-app")
    args.platform, args.suite, args.bundle = "ios", "workflows", Joplin.bundle
    benchmark.run.validate_device(parser, args)
    ios_timing.validate_runner(parser, args)
    devices = subprocess.check_output(["xcrun", "simctl", "list", "devices", "booted"], text=True)
    if f"OssMobileBench19 ({args.serial})" not in devices:
        parser.error("Requires a dedicated OssMobileBench19 simulator")
    args.output.mkdir(parents=True)
    stop(args)
    app = Joplin(args)
    if args.wda_app:
        profiles = ["lean", "parallel"] if args.compare_parallel else ["default", "lean", "no-logs", "host-launch"]
        args.ios_text_input = args.ios_input_refs = args.reboot_ios_before_attempt = True
        args.ios_typing_frequency = 30
        shared = nullcontext()
    else:
        profiles = ["default", "idle", "cool", "short"]
        shared = benchmark.wda_process(args, args.output)
    with shared, (args.output / "replay.jsonl").open("x") as out:
        for index, profile in enumerate(profiles + profiles[::-1]):
            metrics = {}
            if args.wda_app:
                args.parallel_wda = profile == "parallel"
                args.ios_startup = "lean" if args.parallel_wda else profile
                metrics.update(ios_timing.prepare(args))
                metrics.update(ios_timing.prepare_wda(args, "focused"))
            else:
                args.ios_timing = profile
            directory = args.output / f"{index}-{profile}"
            directory.mkdir()
            stop(args)
            app.restore()
            since = time.monotonic()
            try:
                start = benchmark.backend if args.wda_app else benchmark.run.server
                with start("focused", args, directory):
                    if args.wda_app:
                        discovering = time.monotonic()
                        metrics.update(benchmark.discover("focused", args.port, directory, ios_text_input=True))
                        ready = time.monotonic()
                        metrics.update(startup_seconds=round(ready - since, 3),
                                       discovery_seconds=round(ready - discovering, 3))
                    stop(args)
                    launch(args)
                    if notes(app.read()) != app.before:
                        raise RuntimeError("Unexpected initial Joplin state")
                    client = benchmark.HERE / "ios-todo-replay.mjs"
                    proc = subprocess.run(["node", client, str(args.port)], text=True, capture_output=True, timeout=100)
                    (directory / "client.log").write_text(proc.stdout + proc.stderr)
                    calls = [json.loads(line) for line in proc.stdout.splitlines()]
                    row = dict(index=index, profile=profile, calls=calls, oracle=app.verify("todo")[1],
                               exit_code=proc.returncode, touch_timeouts=ios_timing.touch_timeouts(args.serial, since),
                               **metrics)
                    print(json.dumps(row), file=out, flush=True)
            finally:
                stop(args)
                app.restore()


if __name__ == "__main__":
    main()
