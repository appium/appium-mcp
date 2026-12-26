"""Compare two built checkouts with the shared UI tools enabled in both."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "android-agent-ab"))
import run
import workflows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task", choices=list(workflows.TASKS), action="append", help="Workflow to compare (default: scroll)")
    parser.add_argument("--compare-hold-duration", action="store_true",
                        help="Use focused in both arms, enabling the 800 ms hold only in the after arm")
    parser.add_argument("--pairs", type=int, default=2, help="Paired repetitions per workflow")
    parser.add_argument("--before", required=True, type=Path, help="Baseline checkout with dist and workflow server")
    parser.add_argument("--after", required=True, type=Path)
    parser.add_argument("--platform", choices=("ios", "android"), required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument("--wda-port", type=int, default=19782)
    parser.add_argument("--model", default="gpt-6.2-sol")
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.pairs < 1:
        parser.error("--pairs must be positive")
    run.validate_device(parser, args)
    args.suite = "workflows"
    args.output.mkdir(parents=True)
    with (args.output / "results.jsonl").open("x") as output:
        for pair in range(1, args.pairs + 1):
            for index, task in enumerate(args.task or ["scroll"]):
                arms = ("before", "after") if (pair + index) % 2 else ("after", "before")
                for arm in arms:
                    run.HERE = getattr(args, arm).resolve() / "evals/android-agent-ab"
                    attempt = args.output / f"{pair}-{task}-{arm}"
                    plugin = "compact"
                    if args.compare_hold_duration:
                        plugin = "focused"
                        args.short_hold = arm == "after"
                    row = run.attempt(args, task, plugin, pair, attempt)
                    if args.compare_hold_duration and task == "pin":
                        row["final_route"] = workflows.state(args)["route"]
                    row["arm"] = arm
                    print(json.dumps(row), file=output, flush=True)
                    print(pair, arm, row["passed"], row["seconds"], flush=True)


if __name__ == "__main__":
    main()
