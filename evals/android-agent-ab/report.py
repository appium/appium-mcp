"""Summarize first attempts; retain timeouts and never impute missing token usage."""
import json
from pathlib import Path
from statistics import median
import sys


def summarize(rows):
    result = {}
    for arm in sorted({r["arm"] for r in rows}):
        runs = [r for r in rows if r["arm"] == arm]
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
            "snapshots_after_actions": sum(
                first == "appium_agent_actions" and second == "appium_agent_snapshot"
                for r in runs for first, second in zip(r["calls"], r["calls"][1:])
            ),
            "runs_using_agent_tools": sum(any(c.startswith("appium_agent_") for c in r["calls"]) for r in runs),
        }
        if all("post_action_reads" in r for r in runs):
            reads = [r["post_action_reads"] for r in runs]
            result[arm]["post_action_read_calls"] = sum(map(len, reads)) if None not in reads else None
    return result


if __name__ == "__main__":
    rows = [json.loads(line) for line in Path(sys.argv[1]).read_text().splitlines()]
    print(json.dumps(summarize(rows), indent=2))
