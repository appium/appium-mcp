"""Compare two built checkouts with the experimental plugin enabled in both."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "android-agent-ab"))
import run


def main():
    parser = argparse.ArgumentParser(description=__doc__)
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
    run.validate_device(parser, args)
    args.suite = "workflows"
    args.output.mkdir(parents=True)
    with (args.output / "results.jsonl").open("x") as output:
        for pair, arm in [(1, "before"), (1, "after"), (2, "after"), (2, "before")]:
            run.HERE = getattr(args, arm).resolve() / "evals/android-agent-ab"
            attempt = args.output / f"{pair}-scroll-{arm}"
            row = run.attempt(args, "scroll", "experimental", pair, attempt)
            row["arm"] = arm
            print(json.dumps(row), file=output, flush=True)
            print(pair, arm, row["passed"], row["seconds"], flush=True)


if __name__ == "__main__":
    main()
