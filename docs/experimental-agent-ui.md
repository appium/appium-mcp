# Experimental agent UI interactions

## Choose a mode

### Refs or Focused?

Both CLI plugins can create, attach to and finish sessions. Choose based on
what the agent needs to do **after the app opens**.

| Task | Start with | Tools |
| --- | --- | ---: |
| Operate a prepared app using screen labels, taps, text entry and scrolling | [Standalone Refs](#start-standalone-refs) | 4 |
| Relaunch or switch apps, change context, inspect locators, capture screenshots or [write a test](generate-tests.md#write-a-standalone-appium-test-with-focused) | [Focused](#start-focused-on-a-prepared-device) | 13 |
| Operate an app in a session already managed by your client | [Host-managed Refs](agent-host.md#runtime-modes) | 3 |

Use [Compact](#plugin-reference) for device discovery and preparation.
For test runner diagnostics, see [Trace](#native-failure-evidence).

### Start standalone Refs

Install once and run the command from the same project directory.
Choose one agent plugin per server.

```sh
npm install appium-mcp
npx appium-mcp --plugin appium-mcp/experimental/agent-refs
```

| Tool | What the agent can do |
| --- | --- |
| `appium_session_management` | Create, attach, list, select, detach or delete sessions |
| `appium_agent_snapshot` | Read the screen and get short references to controls |
| `appium_agent_actions` | Act on refs and read the resulting screen in the same call |
| `appium_agent_scroll` | Scroll once or look for a label |

Set the target app in the session capabilities or open it before attaching.
For example, Refs can launch an iOS app at session creation with `appium:bundleId`.
To terminate and reactivate it during the same session, use Focused.

### Start Focused on a prepared device

Install the package and start the [Focused catalog](#focused-catalog) from the same
project directory. The CLI resolves plugins from that directory.

```sh
npm install appium-mcp
npx appium-mcp --plugin appium-mcp/experimental/agent-focused
```

Focused can use the same three UI tools. For example, try a native snapshot
of a WKWebView first. If the task needs DOM access, use `appium_context` to
switch to the WebView and inspect it with standard tools. If the first context list
contains only `NATIVE_APP`, [check again after the page loads](experimental-agent-results.md#roam-on-ios-simulator). Return to `NATIVE_APP`
and get a fresh snapshot before using native refs again.

### Local and remote sessions

Pass one of the following examples to `appium_session_management`, replacing
the placeholders. Both CLI profiles assume the device is ready. If it needs
setup, [select and prepare it](getting-started.md#start-a-session) in Compact
and continue in that server. Device selections do not carry over between processes.

**Create a local session** with explicit capabilities. This Android example
uses a serial from `adb devices`. For iOS, include the device UDID and any
WebDriverAgent capabilities your setup needs.

```json
{"action":"create","platform":"android","capabilities":"{\"appium:udid\":\"<device serial>\"}"}
```

**Attach to an existing session** using the URL and ID supplied by its owner.
You can also [create a remote session](remote.md#create-a-session).

```json
{"action":"attach","remoteServerUrl":"http://127.0.0.1:4723","sessionId":"<session ID>"}
```

Call `appium_agent_snapshot` with `{}` for the active session. For native
mobile interactions, keep the session in `NATIVE_APP`. Get a fresh snapshot
after selecting another session.

| How you started | Finish with `appium_session_management` | Result |
| --- | --- | --- |
| Created a session for the task | `{"action":"delete","sessionId":"<session ID>"}` | Stops that session |
| Attached to someone else's session | `{"action":"detach","sessionId":"<session ID>"}` | Leaves it running for the owner |

In [host-managed Refs](agent-host.md#runtime-modes), the host handles both steps.

## Interact with a screen

1. Call `appium_agent_snapshot` with `{}` for the active session, or pass `sessionId`. The response contains a `snapshot` ID and `rows` in source order. Each row has a role and label, with an optional checked state. Snapshots report a boolean for iOS switches and Android checkable controls when known, for example `["Switch","Trip alerts",false]`. Its zero-based index is the ref.
2. Pass the snapshot ID and ref to the action tool for the same session. For example, if `Travel pass` is row 1, call `appium_agent_actions` with the following arguments.

   ```json
   {"snapshot":"<snapshot ID>","steps":[{"action":"double_tap","ref":1}]}
   ```

3. Read the resulting observation and use its snapshot ID and refs for the next action. When a tap reveals a new screen, choose the next target from that response. Finish when the resulting controls or newly visible text confirm the requested outcome. For example, a new “Favorite saved” label can confirm a save even when there are no interactive rows. The `completed` count alone describes how many steps ran.

### Drag between refs

To drag row 0 onto row 1, pass both visible controls from the same native snapshot to `appium_agent_actions`.

```json
{"snapshot":"<snapshot ID>","steps":[{"action":"drag","ref":0,"toRef":1}]}
```

The gesture holds the visible center of the source for 600 ms, moves to the visible center of the destination over 600 ms and releases. Both refs must resolve to distinct elements with different touch points. Check the returned rows or status text to confirm that the app accepted the drop. For a custom path, coordinates or timing, use `appium_perform_actions` in Focused.

### Pinch zoom

Pass `{"action":"pinch_zoom","ref":0,"scale":2}` in `appium_agent_actions` to spread
two fingers on a visible control. Use `0.5` to pinch inward. Scale must be positive
and different from 1. It describes the change in finger separation, so the app
determines the resulting zoom. The tool resolves the live ref, sends both touch
pointers in one W3C Actions command and returns the observation after the batch.
Use `appium_perform_actions` in the full catalog for custom paths or timing.

### Long press

Pass a single step such as `{"action":"long_press","ref":2}` to `appium_agent_actions`. By default the plugin holds the bound element for two seconds using XCUITest’s `mobile: touchAndHold` or UiAutomator2’s `mobile: longClickGesture`. A successful hold returns an observation, so you can choose a menu item or confirm a dialog using its new ref. If the driver loses the response, inspect the UI before repeating the gesture.

To try an 800 ms hold on a prepared device, set `APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD=true`
when starting the server with `agent-refs`, `agent-compact` or `agent-focused`. Test the app’s
recognizer and the device’s touch-and-hold delay first. On an Android emulator
with a 1,500 ms delay, an 800 ms hold selected the route like a tap. The
standard `appium_gesture` tool accepts an explicit duration in milliseconds.

### Text entry and scrolling

`appium_agent_actions` accepts one to eight ordered steps from the same starting snapshot. Native actions include `tap`, `double_tap`, `long_press`, `pinch_zoom`, `drag`, `clear` and `type`. To replace an existing value, clear the field before typing. This example replaces the value in row 0 and taps Submit in row 1.

```json
{
  "snapshot": "<snapshot ID>",
  "steps": [
    {"action": "clear", "ref": 0},
    {"action": "type", "ref": 0, "text": "東京"},
    {"action": "tap", "ref": 1}
  ]
}
```

`type` sends a nonempty string using the driver's native text-entry command. Both text operations accept `EditText`, `TextField`, `SearchField` and `SecureTextField` refs. The driver can accept input while the projected label stays the same, especially for secure fields. MCP tool start logs and optional argument telemetry redact `text` values. Driver logs and app content can still contain typed text.

`appium_agent_scroll` accepts a snapshot ID and a `direction` of `up`, `down`, `left` or `right`. Choose the direction of the content you want to reveal. For example, the following request swipes left to look for a page to the right.

```json
{"snapshot":"<snapshot ID>","direction":"right","untilLabel":"Third"}
```

For a carousel, pass the ref of a wide visible card as `anchorRef`. The horizontal swipe travels between 20% and 80% of the card’s visible width at its center height. Choose a card wide enough for the app to recognize a swipe. The tool rejects moves shorter than 10 screen units. With `untilLabel`, it reuses those coordinates for the entire call even when the card leaves the screen. Use a single swipe and a fresh anchor each time if the carousel itself can move or resize.

```json
{"snapshot":"<snapshot ID>","direction":"left","anchorRef":2,"untilLabel":"First"}
```

The tool scrolls once by default. Pass `untilLabel` to check the live screen first and scroll up to four times for an exact match. Scrolling stops early after two consecutive gestures leave the returned source unchanged. If identical items repeat or the view is still loading, inspect the result and scroll again if needed.

In an Android WebView observed through `NATIVE_APP`, the driver can mark a card as displayed even when it is outside its carousel. Compact snapshots and `untilLabel` ignore elements fully outside a scrollable WebView ancestor's bounds. Partially visible elements still count. If bounds are missing or invalid, the driver’s visibility flags still apply.

On UiAutomator2, scrolls wait 300 ms after releasing the pointer so an immediate tap is less likely to stop a moving list. Check the resulting screen to confirm the selection. The response includes the number of `scrolls` and a new observation.

### Single and batched taps

Use `appium_agent_actions` for one tap or up to eight ordered taps. For one tap, pass `{"snapshot":"<snapshot ID>","steps":[{"action":"tap","ref":1}]}`. To tap two controls already visible on the same screen, send both steps together.

```json
{"snapshot":"<snapshot ID>","steps":[{"action":"tap","ref":0},{"action":"tap","ref":2}]}
```

The response includes one observation and the number of completed steps. If the first tap opens a new screen, use its returned observation to choose the next ref in a separate call.

When migrating from `agent-ui`, `agent-batch` or `agent-actions`, load `agent-compact` to keep all standard tools. Replace `appium_agent_tap` and `appium_agent_batch_tap` with the step format above.

## Interpret observations and recover after a failure

A full response contains `{snapshot, rows}`. Replace all cached rows, including when the array is empty. For a diff containing `{snapshot, base, length, updates}`, verify that `base` matches the cached snapshot ID, resize the rows to `length`, then apply each `[index, row]` update. With a base, the plugin chooses the smaller serialized UTF-8 response, preferring full rows on a tie. To observe again, pass the latest ID as `since` to `appium_agent_snapshot`. Omit `since` for a full snapshot.

Refs belong to one session, native context and snapshot generation. Each accepted observation replaces the generation. A second experimental call on a busy session returns a busy error. Before starting a multi-step request, the plugin binds every target to one live WebDriver element. It resolves the first target last, checks the session before each action and verifies the original element ID again for every subsequent step. After editing an Android field identified by resource ID or content description, revalidation can omit its old text while retaining the other selector predicates and the bound ID. A field identified only by its previous text may require a fresh snapshot.

Execution stops on the first failure. Confirmed actions remain applied. If dispatch times out or the following observation fails, inspect the reported progress and take a full snapshot before deciding whether to retry. The device may still be animating when observed.

### Inspect changes in a WebView

With Compact and a driver that supports JavaScript execution in a WebView,
switch to the WebView first. Use `appium_agent_snapshot` on the same MCP
server and session throughout the test. For example, a test runner can
record two samples and let a troubleshooting agent request the comparison.

| When | Arguments | Result |
| --- | --- | --- |
| Before the test action | `{"webview":"start"}` | Clear earlier samples and save the initial screen. |
| On failure | `{"webview":"mark"}` | Save the failure state. Only the two latest saved samples are kept. |
| During diagnosis | `{"webview":"diff"}` | Compare the saved samples and the current screen without advancing the history. |

Without saved samples, `diff` returns just the current rows. For example,
after refreshing a seat map and trying to click a cached element, the
result might look like this.

```json
{
  "rows": [["#seat", "button", "Seat 5A"]],
  "changes": [{"afterMs": 150, "replaced": ["#seat"]}, {"afterMs": 2050}]
}
```

Rows contain a key, tag, label and optional `disabled` or `checked` flags.
Each interval reports elapsed milliseconds since the previous observation.
Apply `removed`, upsert the rows in `changed`, and follow `order` when present.
`replaced` means a matching DOM ID returned a different WebDriver element ID.
Keys starting with `@` are positions only. These rows cannot be used as native
action refs. Use `since` only in native mode. WebView rows always include
labels, regardless of the native `includeText` option.

The snapshot samples up to 32 rendered controls and labels in document order
in the current frame, with labels limited to 80 characters. A `truncated`
flag indicates additional rows. A missing row can reflect filtering or
truncation. Samples may miss intermediate states and do not guarantee
clickability. Start a new timeline for each test, page or frame. Switching
contexts through MCP clears the saved samples.

## Write a standalone Appium test with Focused

[Use the sample prompt](generate-tests.md#write-a-standalone-appium-test-with-focused) to turn a verified native workflow into a test you can run in CI.

## Performance comparison

For a direct comparison of the four-tool CLI plugin and Focused, see
[Roam on iOS Simulator](experimental-agent-results.md#roam-on-ios-simulator).
The older model benchmark below used the three-tool host mode.

Among the three Appium MCP catalogs in the [Travel preferences benchmark](https://github.com/appium/appium-mcp/blob/3743e3baeaeeac3ff4ee3cecddab42c8ea282c86/evals/mobile-workflows/results/five-providers/README.md),
**Focused took the least total time and host-managed Refs used the fewest tokens.** Both passed all
12 attempts. Compared with Standard, Focused took 42.7% less time and used 47.5% fewer tokens.

| Catalog | Tools | Android passed | iOS passed | Total agent time | Total model tokens | MCP calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Standard | 32 | 6/6 | 4/6 | 442.83 s | 3,383,130 | 184 |
| **Focused** | 13 | 6/6 | 6/6 | **253.80 s** | 1,774,795 | 60 |
| Host-managed Refs | 3 | 6/6 | 6/6 | 277.51 s | **1,368,062** | 59 |

In this local run, Codex ran six tasks once per platform using Appium MCP 3.2.0 and `gpt-6.2-sol` at low reasoning effort.
Totals include failed attempts and retries within a turn. Time excludes server and device
setup. Tokens include cached input and output. Remote latency, `agent-compact` and `auto` were not measured.
See [more benchmarks](experimental-agent-results.md) for other apps and catalog versions.

## Plugin reference

Load one plugin at startup using `appium-mcp/experimental/<plugin>`.
**Standalone Refs, Focused and Compact share the same three UI tools.** Standalone Refs adds session management, Focused includes [ten built-ins](#focused-catalog) and Compact keeps all standard tools.

The plugin and [runtime](agent-host.md#runtime-modes) tables use the default Appium MCP catalog.
Agent tool names omit the `appium_agent_` prefix. Optional tools, other plugins and host policies can change the counts.
Check `tools/list` for the tools your server exposes.

| Startup plugin | Additional agent tools | Available standard tools | Total tools | Recommended use case |
| --- | --- | --- | ---: | --- |
| None (Standard) | None | All 32 | 32 | Use standard Appium commands without screen references. |
| `agent-refs` | `snapshot`, `actions`, `scroll` | `session_management` | **4** | Manage sessions and operate a prepared app through refs. |
| `agent-focused` | `snapshot`, `actions`, `scroll` | [10 selected](#focused-catalog) | **13** | Inspect elements, manage apps or use additional gestures. |
| `agent-compact` | `snapshot`, `actions`, `scroll` | All 32 | 35 | Let the agent discover devices, prepare them and complete UI tasks. |
| `agent-trace` | `snapshot`, `actions`, `scroll`, `failure`, `record`, `history` | All 32 | 38 | Collect [failure evidence](#native-failure-evidence) or [operation history](#operation-history) in a test runner. |

For an active session managed by your host, see [runtime modes](agent-host.md#runtime-modes) for `refs` and `auto`.

From the root of a built checkout, start standalone Refs with

```sh
node packages/appium-mcp/dist/index.js --plugin ./packages/appium-mcp/dist/experimental/agent-refs.js
```

When registering the server in an MCP client with a different working directory, use absolute paths to the entry point and plugin. [CLI plugin loading](plugins.md#load-plugins-from-the-command-line)

### Native failure evidence

Start the server with `--plugin appium-mcp/experimental/agent-trace`. Have your
runner call `appium_agent_snapshot` immediately before an operation. Record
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

#### Save a failure for later inspection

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
`{"action":"clear"}`, switching context or changing the app lifecycle through
MCP clears both the saved failure and operation history. If an observation is
in progress, retry `clear` after it completes.

### Operation history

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
   MCP context switches and lifecycle changes clear the history. On
   desktop, start a new history when changing windows. A mark from
   another window is rejected without overwriting the original samples.

Recording and reading reuse snapshots without driver calls or invalidating
refs. Taking extra snapshots can affect timing. Serialize runner operations
and supply only command kinds and timings. A sample can lag the operation.
If both clicks fall between the same two observations, the transition may
have happened on either side of the second click. Report uncertainty in
that case. The history provides observations, never an automatic verdict.

### Focused catalog

Focused includes the three compact tools and ten built-ins, all with the usual `appium_` prefix. These are `session_management`, `app_lifecycle`, `context`,
`alert`, `mobile_keyboard`, `screenshot`, `get_page_source`, `find_element`,
`gesture` and `perform_actions`. For operations outside this list, use `agent-compact`.

Use `appium_gesture` with `pinch_zoom` for a standard pinch. For a rotation or
three-finger swipe, send one touch pointer per finger in a single
`appium_perform_actions` call. After either tool, take a fresh
`appium_agent_snapshot` before using refs again.

The profile uses [`getToolAllowlist()`](plugins.md#restrict-tool-registration) to filter tools during server registration. A host policy
can further restrict that list. The same list applies to tools registered by other plugins.

## Platform behavior

### Request locators by label

With a compact snapshot, set `locatorFor` to the exact current row label (1–96 UTF-16 code units).
For example, `{"locatorFor":"08:30 Express"}` can add this field to the response.

```json
{
  "target": {
    "ref": 0,
    "labelSource": "aria-label",
    "locator": {"strategy": "css selector", "selector": "button[aria-label=\"08:30 Express\"]"}
  }
}
```

For several labels, `{"locatorFor":["08:30 Express","Reserve"]}` returns
`targets` in request order from one observation. Supply 1–8 labels. Each entry
includes the requested `label`. A missing or ambiguous match returns
`{"label":"Reserve","locator":null}` in its original position. Even a one-item
array returns `targets`.

The field is omitted by default. A diff reports the current target even when no row changed.
The label source can change independently of the label. A missing, ambiguous, editable or
password target returns `target: null`. A caption belonging to a child or an unsuitable
attribute can have `locator: null`. WebView timeline samples have no actionable refs and
cannot be combined with this option.

The candidate comes from the same observation. Check for exactly one live match and verify
the intended target before using it in a test. Filtered or offscreen elements can still
match, and rendered text can differ from the DOM text used by XPath. After a failure
report consumes a baseline, request a fresh snapshot without `since`.

### Desktop observations

The agent plugins select a desktop reader using remote session capabilities.
They retain the same snapshot IDs, rows, text, diffs and zero-based refs. Desktop refs support
tap only. The current window must match the original window. Re-read the screen after a
failed action and verify the outcome before continuing.

- A desktop browser session with a nonempty `browserName` uses a fixed read-only DOM script.
  It returns visible named buttons and links, plus headings, alerts and status labels.
  It does not inspect input values, frames or shadow roots. Each tap rechecks the label and
  WebDriver element identity. The client must support script execution and window handles.
- A native Windows session requires UI Automation XML with a Window root and explicit
  visibility and enabled flags. It uses button and text names, omitting title bars,
  editable and password subtrees. Taps require the advertised `windows: invoke` extension.
  A failed invocation never falls back to a pointer click.

Both readers omit controls with duplicate labels. Mobile browser sessions still require
the native context. These readers do not change session creation or attachment.

### Mobile observations

The snapshot includes named controls and skips decorative nodes, hidden or disabled subtrees and duplicate selectors. XCUITest reads WDA's JSON tree with `mobile: source` and per-request `excludedAttributes` to omit unused attributes such as frames and accessibility flags. Compact observations retain traits to identify selected controls. Visibility and enabled state are retained, and layout containers are traversed to reach controls. Other drivers use their XML page source.

Observations can include up to three standalone labels in `text`. Actions, scrolls that moved at least once and snapshots with `since` report newly visible labels. Use `since` to catch a delayed status message. A fresh snapshot with no controls includes the first eligible labels, so a client can read a text-only result without fetching the full source. For example, a result screen can return `"rows": [], "text": ["Favorite saved"]`. These strings carry no refs. The plugin normalizes whitespace, limits each label to 96 UTF-16 code units, removes duplicates and preserves source order. It skips longer labels, duplicates of control rows, and text inside recognized input fields or keyboard subtrees. On Android, the plugin reads the `text` attribute of noninteractive `android.widget.TextView` elements from the XML already used for the observation. A label must report `displayed="true"` (as in UiAutomator2) or, when `displayed` is absent, `visible="true"` (as in Espresso). Either flag set to `false` hides the subtree. The XML format determines eligibility regardless of the driver name. It skips input hints, password and editable subtrees, text-entry keys, and recognizable native input-method containers. A standalone snapshot establishes the baseline. A dialog title such as “Pin Route 3?” identifies the confirmation prompt. Returning to the list after tapping Confirm shows navigation. Verifying the pinned state on screen requires a separate indicator in the app.

With compact snapshots, pass `{"includeText":true}` to see up to three
eligible status labels even when they were present before. This uses the
same filtering and size limits as the feedback above. It works within the
three-tool catalog. It does not return raw XML.

On UiAutomator2, compact snapshots also accept an optional `attributes`
list. Select one or more of `resource-id`, `content-desc` and `enabled`.
For example, request `{"includeText":true,"attributes":["content-desc","resource-id"]}`
to distinguish an accessibility ID from a button's display label and find
the resource ID of a status message in the same source read.

```json
{
  "snapshot": "example",
  "rows": [["Button", "Reserve"]],
  "text": ["Seats available"],
  "attributes": {"0": {"content-desc": "Reserve"}},
  "textAttributes": {"0": {"resource-id": "android:id/message"}}
}
```

`attributes` uses current row refs. `textAttributes` uses indexes in this
response's `text` array, which cannot be used as refs. Replace both maps
on every read, including diffs with empty `updates`. Request attributes on
each snapshot where you need them. They do not change row filtering,
selectors or actions. Disabled controls remain filtered out. Missing keys
are unknown. The maps omit empty strings, strings longer than 96 UTF-16
code units, password controls and ambiguous normalized status labels.
Attribute values come from the app and do not establish locator uniqueness.

After a compact UiAutomator2 tap, a blank result, a fragment of the previous
screen or a list reduced from four or more controls to at most one can
indicate an unfinished transition. When there is no new status text,
the plugin waits 180 ms and reads once more in the same session.
This happens only after a tap at the end of a batch. Android View and
FloatingActionButton labels use short class names in compact rows.
The live selectors retain the original class.

On iOS, compact rows append `(selected)` when the accessibility traits
report selection. Absence of this suffix does not prove that a control
is unselected. The button value is never copied into its label.

On Android, an unlabeled clickable layout with no resource ID can use a
displayed, noninteractive TextView as its caption. The TextView must be
a direct child or one layout below the row. A single `android:id/title`
takes precedence over a summary. Ambiguous captions are skipped. The ref
rechecks the caption and taps the parent.

On iOS, a visible, enabled control can sit inside an invisible `Other` or
`CollectionView` layout. Both snapshot collection and live lookup allow
these wrappers. Disabled ancestors and hidden controls remain excluded.
Status text normally requires visible ancestors. Within a visible WebView,
WebKit can mark an anonymous `Other` layout as invisible. A visible, enabled
static label below it can still report the outcome of an action. The wrapper
must have no name, label, value or traits. Field and keyboard exclusions still apply.

On some iPhones, WDA also marks the native container *outside* a WKWebView
as invisible. If that anonymous container fills the window and its only child
is a visible full-window WebView, compact snapshots can report a visible
level-one heading through full-window layout wrappers. The heading and its
single static text leaf must agree on the label and fit within their bounds.
A visible full-window SwiftUI scroll view under the same kind of host can
also report headings in an anonymous content group.

Refs and Focused can also report a short, visible status label beside a
search or validation form in these layouts. The supported patterns are a
message after a search field and button, or a message between the last
input and the submit button. WebKit must expose a separate group with
one static text leaf for the message. This does not enable general page
text or text inside fields, buttons or keyboards.

For these additional labels, the server skips matches containing a distinct
input value reported by WDA in the same form. WDA may report the field
label for an empty field or mask a secure value. This check cannot detect
all personal data in app-rendered messages. Use synthetic data when sharing
traces.

For iOS compact refs, a native XCUITest class chain checks the type, available name and label, visibility, enabled state and each ancestor up to the application. The match must be unique across the app. Supported roles include buttons, text fields, search fields, secure text fields, switches, cells, links, checkboxes and radio buttons. Localized labels and punctuation are supported. The plugin falls back to guarded XPath for depths outside 1–16, identity strings over 96 UTF-16 code units or containing unsupported characters, and inconclusive or unsupported class-chain queries. [XCUITest locator strategies and speed rankings](https://appium.github.io/appium-xcuitest-driver/latest/reference/locator-strategies/)

A ref-based double-tap uses `mobile: doubleTap` with the bound element ID on XCUITest. Android uses the center of the element's rectangle and a W3C touch sequence. The iOS fixture uses a native UIKit recognizer. JavaScript-bridged recognizers may process these sequences differently.

## Reproduce the benchmarks

See [fixture commands and methodology](experimental-agent-results.md#reproduce-the-benchmarks).

## Host integration

<a id="optional-observations-in-an-embedded-host"></a>
<a id="runtime-modes"></a>
<a id="switch-tools-between-model-turns"></a>
<a id="switch-the-server-catalog-at-runtime"></a>
<a id="automatic-fallback-for-a-dedicated-server"></a>
<a id="manual-switching"></a>

[Select a runtime mode](agent-host.md#runtime-modes), [filter tools per turn](agent-host.md#switch-tools-between-model-turns)
or [switch catalogs for the server](agent-host.md#switch-the-server-catalog-at-runtime).
