"""Export de-identified per-attempt metrics from a workflow run directory."""
import argparse
import json
from pathlib import Path
import re


def collect(directory):
    for line in (directory / "results.jsonl").read_text().splitlines():
        row = json.loads(line)
        attempt = directory / f"{row['pair']}-{row['task']}-{row['arm']}"
        events = (json.loads(line) for line in (attempt / "events.jsonl").read_text().splitlines())
        results = [e["item"].get("result") for e in events if e["type"] == "item.completed"
                   and e["item"]["type"] == "mcp_tool_call"]
        # Measure the JSON visible in the agent transcript, independent of whitespace/encoding in the event file.
        row["result_bytes"] = sum(len(json.dumps(r, separators=(",", ":"), ensure_ascii=False).encode())
                                  for r in results if r is not None)
        row["rate_limited"] = "429 Too Many Requests" in (attempt / "stderr.log").read_text(errors="replace")
        if row["arm"] == "agent-device":
            # The relay has no Appium command log. Backend capture counts are in producer diagnostics.
            yield row
            continue
        log = (attempt / "server.log").read_text(errors="replace")
        window = log.split("AGENT_AB_READY", 1)[1].split("retained after MCP disconnect", 1)[0]
        window = window.split("info appium-mcp Deleting session", 1)[0]
        # This counts forwarded WebDriverAgent/UiAutomator2 HTTP requests, not local driver calls or adb.
        row["proxy_requests"] = len(re.findall(r"Proxying \[(?:GET|POST|DELETE) ", window))
        row["snapshot_ms"] = [int(ms) for ms in re.findall(
            r'"tool":"appium_agent_snapshot","durationMs":(\d+),"isError":false', window)]
        row["interaction_ms"] = [[tool, int(ms)] for tool, ms in re.findall(
            r'"tool":"(appium_(?:agent_(?:actions|tap|batch_tap|scroll)|gesture|set_value|perform_actions))",'
            r'"durationMs":(\d+),"isError":false', window)]
        yield row


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", nargs="+", type=Path)
    for directory in parser.parse_args().directory:
        for row in collect(directory):
            print(json.dumps(row))
