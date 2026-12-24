"""Check and publish only aggregate metrics, fixture values and discovered tool definitions."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
from statistics import median

from benchmark import ARMS, workflows
import collect
import report


def summarize(rows):
    output = {}
    for platform in sorted({row["platform"] for row in rows}):
        runs = [row for row in rows if row["platform"] == platform]
        summary = report.summarize(runs)
        for arm, stats in summary.items():
            group = [row for row in runs if row["arm"] == arm]
            if platform == "ios" and any("touch_timeouts" in r for r in group):
                counts = [r["touch_timeouts"] for r in group if r.get("touch_timeouts") is not None]
                stats.update(touch_timeout_logs=len(counts),
                             touch_timeouts=sum(counts) if len(counts) == len(group) else None,
                             simulator_restart_seconds=round(sum(r["simulator_restart_seconds"] for r in group), 3))
            if any("wda_mode" in row for row in group):
                stats.update(wda_modes=sorted({r["wda_mode"] for r in group if "wda_mode" in r}),
                             wda_install_seconds=round(sum(r.get("wda_install_seconds", 0) for r in group), 3))
            stats.update(
                median_startup_seconds=median(row["startup_seconds"] for row in group),
                result_bytes=sum(row["result_bytes"] for row in group),
                failed_calls=sum(len(row["failed_calls"]) for row in group),
                scope_refusals=sum(len(row["scope_refusals"]) for row in group),
                failed_tasks=[row["task"] for row in group if not row["passed"]],
                rate_limited=sum(row["rate_limited"] for row in group),
                tool_counts=sorted({row["tool_count"] for row in group}),
                catalog_variants=len({row["catalog_sha256"] for row in group}),
            )
        output[platform] = summary
    return output


def export(directories, dest, arms=ARMS):
    rows = []
    catalogs = {}
    baselines = {}
    for directory in directories:
        for row in collect.collect(directory):
            key = f"{row['pair']}-{row['task']}-{row['arm']}"
            data = (directory / key / "tools.json").read_bytes()
            if hashlib.sha256(data).hexdigest() != row["catalog_sha256"]:
                raise ValueError(f"Discovery changed for {key}")
            catalogs[row["catalog_sha256"]] = data
            if "app" in row:
                from real_apps import joplin_passed
                from immich_eval import passed as immich_passed
                baseline = json.loads((directory / "baseline.json").read_text())
                name = row["platform"] + "-" + row["app"]
                if baselines.setdefault(name, baseline) != baseline:
                    raise ValueError("Mismatched initial state")
                verify = {"Joplin": joplin_passed, "Immich": immich_passed}[row["app"]]
                achieved = verify(baseline, row["state"], row["task"])
            else:
                achieved = row["state"] == {**workflows.INITIAL, **workflows.TASKS[row["task"]][1]}
            if achieved != row["oracle"]:
                raise ValueError(f"State changed during verification for {key}")
            rows.append(row)
    if len({r.get("app") for r in rows}) > 1:
        raise ValueError("Export each app separately")
    counts = Counter((r["platform"], r["pair"], r["task"], r["arm"]) for r in rows)
    if not rows or {r["arm"] for r in rows} != set(arms) or any(counts[platform, pair, task, arm] != 1
                       for platform, pair, task, _ in counts for arm in arms):
        raise ValueError("Require exactly one attempt per provider in each task block")
    dest.mkdir(parents=True, exist_ok=True)
    if baselines:
        (dest / "baselines.json").write_text(json.dumps(baselines, indent=2) + "\n")
    for digest, data in catalogs.items():
        (dest / f"{digest}.json").write_bytes(data)
    (dest / "attempts.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
    (dest / "summary.json").write_text(json.dumps(summarize(rows), indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directories", nargs="+", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--arms", nargs="+", choices=ARMS, default=ARMS)
    options = parser.parse_args()
    export(options.directories, options.output, options.arms)
