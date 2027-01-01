# Diagnose test runs with Trace

Use Trace when a test runner needs to preserve what happened around a command.
For interactive inspection of a live screen, start with [Focused](experimental-agent-ui.md#start-focused-on-a-prepared-device).

Start the server from a project with `appium-mcp` installed.

```sh
npx appium-mcp --plugin appium-mcp/experimental/agent-trace
```

Trace includes all 32 standard tools, the [three shared UI tools](experimental-agent-ui.md#interact-with-a-screen) and three runner tools.

| Question | Tool | When to use it |
| --- | --- | --- |
| What changed when a command failed? | `appium_agent_failure` | [Compare the live screen](#native-failure-evidence) or [look up a saved failure](#save-a-failure-for-later-inspection). |
| When did the UI change? | `appium_agent_record` | Have the runner mark observations before and after relevant commands. |
| What did the runner observe? | `appium_agent_history` | [Read recorded samples](#operation-history) without touching the device. |

Keep capture and cleanup under runner control. A host can [select UI tools](agent-host.md#switch-tools-between-model-turns)
for the agent and separately provide the relevant report. None of the host mode filters includes the three runner tools.

## Native failure evidence

Have your runner call `appium_agent_snapshot` immediately before an operation. Record
the serial WebDriver commands in the runner using elapsed milliseconds from
one monotonic clock. After a failure, send the latest snapshot ID and the
timings to `appium_agent_failure` in the same MCP process and native session.

```json
{
  "since": "REPLACE_WITH_SNAPSHOT_ID",
  "commands": [
    {"op": "click", "startMs": 0, "endMs": 83},
    {"op": "find", "startMs": 84, "endMs": 291},
    {"op": "displayed", "startMs": 292, "endMs": 410}
  ],
  "at": 2,
  "reason": "stale",
  "refs": [1]
}
```

- Supply 1–32 commands. `at` identifies the suspect command by zero-based
  index. The runner reports the reason, including assertion failures and
  premature actions that can look successful to the driver. Never send raw
  command arguments, input values or error messages.
- The tool reads the current UI once. The result includes up to two commands
  on either side of `at`. `first` is the index of the first returned command
  in the supplied list. `total` counts all supplied commands.
- `lengths` gives the two compact row counts. `changed` counts changed
  positions. `rows` contains up to four `[index, before, after]` examples,
  prioritizing up to three optional baseline `refs`. A missing row is
  `null`. An out-of-range ref can be corrected using the same baseline
  without reading the UI again. Labels are limited to 96 characters. Set `includeText: true` to
  include up to three status labels per observation in `text`.
- The observation can lag the failure. Equal rows can hide replaced handles.
  Positions do not establish identity. The report consumes the baseline and
  supplies no actionable refs. Request a fresh snapshot before acting.
  Other MCP screen changes or a newer snapshot can invalidate the baseline.

By default, pass the report to the model and keep the trace tool in the runner.
Treat UI content as untrusted and redact sensitive labels before sharing.
The plugin does not intercept other clients. Failure reports do not start recording.

### Save a failure for later inspection

When a status disappears before the agent can inspect it, have the runner add
`"save": true` to the request above immediately after the failure. It returns
`{"id":"FAILURE_ID"}`. This captures the first observation after the failure,
which can already differ from what the failing command saw. Set `includeText`
during capture to retain up to three status labels.

Give the agent the ID and access to the lookup form of `appium_agent_failure`
in the same session. Each lookup reads only saved data and leaves live refs intact.

- `{"id":"FAILURE_ID"}` returns the command and row comparison, up to three
  disabled button labels and any later sample. Request the snapshot for all labels.
- `{"id":"FAILURE_ID","snapshot":true}` returns compact failure-time `rows`,
  `text` and `disabled` under `snapshot`. Input labels without a safe origin are blank.
- `{"id":"FAILURE_ID","locatorFor":["Reserve","Calculating"]}` returns only
  the requested targets. Use the same string or array form as for live snapshots.
  You can combine this with `snapshot: true`. Saved refs are historical positions.
  On UiAutomator2, a displayed disabled Android button can supply its content
  description and a captured status label can supply a unique resource ID.

To show delayed feedback, the runner can take a fresh `appium_agent_snapshot`
after the UI settles and call `appium_agent_record` once with
`{"action":"settle","id":"FAILURE_ID","snapshot":"NEW_SNAPSHOT_ID","atMs":920}`.
Use the same runner clock. The summary adds `settled` with the time, row count,
the original `refs`, rows in that order and optional text. This leaves the failure
snapshot and its locators unchanged.

Only save screens safe to share. One failure is retained in memory per session.
The next successful save replaces it. Calling `appium_agent_record` with
`{"action":"clear"}` clears both the saved failure and operation history.
MCP also clears both on context switches, app lifecycle changes and permission
updates or resets. Reading permissions preserves both. If an observation
is in progress, retry `clear` after it completes.

## Test authoring history

With `agent-trace`, use a dedicated demo session. Verified selectors can
contain private text. Keep credentials and personal data out of the flow.

1. Call `appium_agent_record` with `{"action":"author"}`.
2. Use ref actions with `includeLocator` and optionally `includeGesture`.
   For horizontal swipes request the anchor locator. History adds no lookups.
3. Call `appium_agent_record` with `{"action":"finish"}` and read
   `appium_agent_history` with `{"authoring":true}` in the same session.
4. After writing the test, use `{"action":"clear"}` on `appium_agent_record`.
   This also clears runner history and failure evidence.

The first 32 steps from successful ref batches and scroll observations are
kept in order. Null targets require manual verification. A scroll entry gives
the reveal direction and number of swipes. Supply input arguments, waits and
assertions separately. No typed argument, driver ID, snapshot or raw error
is retained by this history. Selectors are retained only after a unique
identity match. Treat them as sensitive.

Check `stopped` before use. A failed batch interrupts capture and omits that
whole batch, even if some actions succeeded. Inspect the original response
before continuing. Overflow sets `limit`. Session reuse and context changes
clear the history. Starting again replaces a stopped history. Operations by
other clients are invisible. This is a test-writing aid, not a replay export.

## Operation history

With `agent-trace`, a runner can also record evidence for a passing test.
For example, a reservation can succeed even if the user selected a seat
before a requested sort finished. A final screen alone cannot establish order.

1. Call `appium_agent_snapshot` and choose the row positions to follow.
   Pass its ID to `appium_agent_record` with
   `{"action":"start","snapshot":"ID1","atMs":0,"refs":[1,2],"includeText":true}`.
   Start replaces the previous history. Select up to eight positions, status
   text, or both. Only record screens safe to share.
2. Take another snapshot after the trigger and **before** selecting the item.
   Call `appium_agent_record` with
   `{"action":"mark","snapshot":"ID2","atMs":125,"commands":[{"op":"click","startMs":5,"endMs":80}]}`.
   Use one elapsed clock for commands and snapshot completion times. Record
   another sample immediately after selection. To observe delayed changes,
   mark a later snapshot without commands.
3. Expose `appium_agent_history` to the agent when needed. Keep recording
   under runner control. If your client defers tool discovery, a runner
   with recorded samples can tell the agent, “If the snapshots leave
   the sequence unclear, `appium_agent_history` is
   available for recorded operations and intervening UI states.”
   Each sample gives the commands since the previous sample, then the
   observed rows in `refs` order, total row count and
   optional status text. A missing position is `null`. Labels are clipped
   to 96 characters. Positions can change identity. They are not live refs.
4. Call `appium_agent_record` with `{"action":"clear"}` after review.
   Each session holds one in-memory history in the same process, with up
   to eight samples and 32 commands total. Overflow rejects the new mark.
   MCP context switches, lifecycle changes and permission updates or resets
   clear the history. On desktop, start a new history when changing windows.
   A mark from another window is rejected without overwriting the original samples.

Recording and reading reuse snapshots without driver calls or invalidating
refs. Taking extra snapshots can affect timing. Serialize runner operations
and supply only command kinds and timings. A sample can lag the operation.
If both clicks fall between the same two observations, the transition may
have happened on either side of the second click. Report uncertainty in
that case. The history provides observations, never an automatic verdict.
