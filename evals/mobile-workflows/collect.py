"""Export de-identified per-attempt metrics from a workflow run directory."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re


# Completed MCP calls in the active-session Appium UI allowlist. A combined
# action/observation ends the previous read sequence and never counts as a reread.
ACTIONS = {"appium_agent_actions", "appium_agent_batch_tap", "appium_agent_tap", "appium_agent_scroll",
           "appium_drag_and_drop", "appium_perform_actions", "appium_gesture", "appium_set_value",
           "appium_mobile_press_key", "appium_agent_type"}
READS = {"appium_agent_snapshot", "appium_get_page_source", "appium_screenshot", "generate_locators",
         "appium_find_element", "appium_find_elements", "appium_get_element_attribute", "appium_get_text",
         "appium_get_window_size", "appium_get_active_element"}


def post_action_reads(calls):
    """Standalone UI reads following the last mutation request, or None if there was no mutation."""
    tail = None
    for call in calls:
        name = call["tool"]
        action = (call.get("arguments") or {}).get("action")
        if (name in ACTIONS or (name == "appium_alert" and action in ("accept", "dismiss"))
                or (name == "appium_mobile_keyboard" and action == "hide")):
            tail = []
        elif tail is not None and (name in READS or (name == "appium_alert" and action == "get_text")
                                   or (name == "appium_mobile_keyboard" and action == "is_shown")):
            tail.append(name)
    return tail


def gesture_observations(calls):
    """Count direct reads and exact snapshot reuse on the next MCP call."""
    metrics = dict(gestures=0, inline_snapshots=0, next_uses_snapshot=0, next_is_read=0)
    for index, call in enumerate(calls):
        if call["tool"] not in ("appium_gesture", "appium_perform_actions"):
            continue
        metrics["gestures"] += 1
        following = calls[index + 1] if index + 1 < len(calls) else {}
        metrics["next_is_read"] += following.get("tool") in READS
        for block in (call.get("result") or {}).get("content", [])[1:]:
            try:
                state = json.loads(block.get("text", ""))
            except json.JSONDecodeError:
                continue
            if isinstance(state, dict) and state.get("snapshot") and "rows" in state:
                metrics["inline_snapshots"] += 1
                metrics["next_uses_snapshot"] += (following.get("arguments") or {}).get("snapshot") == state["snapshot"]
                break
    return metrics


def requests_long_press(call):
    """Identify explicit long-press requests in a completed MCP tool call."""
    args = call.get("arguments") or {}
    if call["tool"] == "appium_agent_actions":
        return any(isinstance(step, dict) and step.get("action") == "long_press"
                   for step in (args.get("steps") or []))
    return call["tool"] == "appium_gesture" and args.get("action") == "long_press"


def element_lookup_counts(log):
    """Count WDA/UiAutomator2 find-all HTTP requests by their actual locator strategy."""
    return dict(Counter(re.findall(r'Proxying \[POST /elements\] [^\n]*?with body: \{"(?:using|strategy)":"([^"]+)"', log)))


def pin_hold_metrics(calls, log):
    """Measure the first standalone ref hold, keeping errors and missing observations distinct."""
    dispatched = []
    for path, body in re.findall(r'Proxying \[POST (/wda/element/[^/ ]+/touchAndHold|/appium/gestures/long_click)\]'
                                 r' [^\n]*?with body: (\{[^\n]+\})', log):
        duration = json.loads(body)["duration"]
        dispatched.append(round(duration * 1000) if path.startswith("/wda/") else duration)
    metrics = {"dispatched_hold_ms": dispatched, "first_hold_dialog": None, "first_hold_ms": None}
    first = next((c for c in calls if requests_long_press(c)), None)
    if first is None or first["tool"] != "appium_agent_actions" or len(first["arguments"]["steps"]) != 1:
        return metrics
    result = first.get("result") or {}
    if result.get("isError"):
        return metrics
    for block in result.get("content", []):
        if block.get("type") != "text":
            continue
        try:
            observation = json.loads(block["text"])
        except (KeyError, ValueError):
            continue
        if not isinstance(observation, dict) or observation.get("completed") != 1:
            continue
        rows = observation.get("rows", []) + [row for _, row in observation.get("updates", [])]
        labels = {row[1].casefold() for row in rows}
        metrics["first_hold_dialog"] = ("Pin Route 3?" in observation.get("text", [])
                                        and {"confirm", "cancel"} <= labels)
        break
    actions = [c for c in calls if c["tool"] == "appium_agent_actions"]
    times = re.findall(r'"tool":"appium_agent_actions","durationMs":(\d+),"isError":(true|false)', log)
    if len(actions) == len(times):
        ms, failed = times[actions.index(first)]
        if failed == "false":
            metrics["first_hold_ms"] = int(ms)
    return metrics


def collect(directory):
    for line in (directory / "results.jsonl").read_text().splitlines():
        row = json.loads(line)
        attempt = directory / f"{row['pair']}-{row['task']}-{row['arm']}"
        events = (json.loads(line) for line in (attempt / "events.jsonl").read_text().splitlines())
        calls = [e["item"] for e in events if e["type"] == "item.completed" and e["item"]["type"] == "mcp_tool_call"]
        if "catalog_sha256" in row:
            row["failed_calls"] = [c["tool"] for c in calls
                                   if c.get("status") == "failed" or c.get("error")
                                   or (c.get("result") or {}).get("isError")]
            row["scope_refusals"] = [c["tool"] for c in calls if any(
                block.get("text") in ("Use UI tools on the active device session.",
                                      "Use UI tools on the active emulator session.")
                for block in (c.get("result") or {}).get("content", []))]
        results = (call.get("result") for call in calls)
        # Measure the JSON visible in the agent transcript, independent of whitespace/encoding in the event file.
        row["result_bytes"] = sum(len(json.dumps(r, separators=(",", ":"), ensure_ascii=False).encode())
                                  for r in results if r is not None)
        row["rate_limited"] = "429 Too Many Requests" in (attempt / "stderr.log").read_text(errors="replace")
        if row["arm"] in ("agent-device", "argent"):
            # The external servers have no Appium command log.
            yield row
            continue
        row["post_action_reads"] = post_action_reads(calls)
        if row["arm"] == "focused":
            row.update(gesture_observations(calls))
        if row["task"] == "pin":
            row["long_press_tools"] = [c["tool"] for c in calls if requests_long_press(c)]
        log = (attempt / "server.log").read_text(errors="replace")
        window = log.split("AGENT_AB_READY", 1)[1].split("retained after MCP disconnect", 1)[0]
        window = window.split("info appium-mcp Deleting session", 1)[0]
        # This counts forwarded WebDriverAgent/UiAutomator2 HTTP requests, not local driver calls or adb.
        row["proxy_requests"] = len(re.findall(r"Proxying \[(?:GET|POST|DELETE) ", window))
        row["element_lookups"] = element_lookup_counts(window)
        if row["task"] == "pin" and "final_route" in row:
            row.update(pin_hold_metrics(calls, window))
        row["snapshot_ms"] = [int(ms) for ms in re.findall(
            r'"tool":"appium_agent_snapshot","durationMs":(\d+),"isError":false', window)]
        row["interaction_ms"] = [[tool, int(ms)] for tool, ms in re.findall(
            r'"tool":"(appium_(?:agent_(?:actions|tap|batch_tap|scroll|type)|gesture|set_value|perform_actions))",'
            r'"durationMs":(\d+),"isError":false', window)]
        yield row


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", nargs="+", type=Path)
    for directory in parser.parse_args().directory:
        for row in collect(directory):
            print(json.dumps(row))
