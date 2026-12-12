"""Summarize first attempts; retain timeouts and never impute missing token usage."""
import json
from pathlib import Path
from statistics import median
import sys


def summarize(rows):
    result = {}
    for arm in ("existing", "experimental"):
        runs = [r for r in rows if r["arm"] == arm]
        if not runs:
            continue
        passed = [r for r in runs if r["passed"]]
        tokens = [r["total_tokens"] for r in runs if r["total_tokens"] is not None]
        result[arm] = {
            "attempts": len(runs), "first_pass": len(passed),
            "first_pass_rate": len(passed) / len(runs),
            "total_attempt_seconds": round(sum(r["seconds"] for r in runs), 3),
            "median_attempt_seconds": median(r["seconds"] for r in runs),
            "median_success_seconds": median(r["seconds"] for r in passed) if passed else None,
            "usage_available": len(tokens),
            "total_tokens": sum(tokens) if len(tokens) == len(runs) else None,
            "median_reported_tokens": median(tokens) if tokens else None,
            "mcp_calls": sum(len(r["calls"]) for r in runs),
            "runs_using_agent_tools": sum(any(c.startswith("appium_agent_") for c in r["calls"]) for r in runs),
        }
    return result


if __name__ == "__main__":
    rows = [json.loads(line) for line in Path(sys.argv[1]).read_text().splitlines()]
    print(json.dumps(summarize(rows), indent=2))
