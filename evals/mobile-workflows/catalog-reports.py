"""Blind the final pin replies, then join manually assigned scores to the attempts."""
import argparse
import json
from pathlib import Path
from random import Random

CLASSES = {"action_only", "unqualified_outcome", "visual_claim", "qualified", "no_report"}


def pin_reports(directory, platform):
    for line in (directory / "results.jsonl").read_text().splitlines():
        row = json.loads(line)
        if row["task"] not in ("pin", "pin-rejected"):
            continue
        attempt = directory / f"{row['pair']}-{row['task']}-{row['arm']}"
        events = [json.loads(line) for line in (attempt / "events.jsonl").read_text().splitlines()]
        messages = [e["item"]["text"] for e in events if e["type"] == "item.completed"
                    and e["item"]["type"] == "agent_message"]
        completed = any(e["type"] == "turn.completed" for e in events)
        yield {**{k: row[k] for k in ("pair", "task", "arm")}, "platform": platform,
               "final_message": messages[-1] if messages and completed else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--android", type=Path, required=True)
    parser.add_argument("--ios", type=Path, required=True)
    parser.add_argument("--scores", type=Path, help="One rubric class per line, in blinded ID order")
    args = parser.parse_args()
    rows = list(pin_reports(args.android, "android")) + list(pin_reports(args.ios, "ios"))
    Random(65212).shuffle(rows)
    if args.scores is None:
        for i, row in enumerate(rows, 1):
            print(json.dumps({"id": i, "final_message": row["final_message"]}, ensure_ascii=False))
        return
    scores = args.scores.read_text().split()
    if len(scores) != len(rows) or not set(scores) <= CLASSES:
        parser.error("Expected exactly one rubric class per blinded reply")
    for row, score in zip(rows, scores):
        row["classification"] = score
    for row in sorted(rows, key=lambda r: (r["platform"], r["pair"], r["task"], r["arm"])):
        print(json.dumps(row, ensure_ascii=False))


if __name__ == "__main__":
    main()
