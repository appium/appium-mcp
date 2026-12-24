# Experimental native UI interactions

These plugins give an agent short references to controls on a native iOS or Android screen.
Choose one UI plugin per server.

## Choose a mode

### Refs or Focused?

Start with **Focused** on a prepared device. Use **Refs** when the host manages the session and the agent only needs screen observations.

| Task | Mode |
| --- | --- |
| Discover or prepare a local device, then operate it | [Compact](#plugin-reference) keeps all standard tools alongside the agent tools. |
| Create or attach to a session, launch an app or [write a standalone test](#write-a-standalone-appium-test-with-focused) | [Focused](#focused-catalog) includes session management, inspection and gestures. |
| Operate an open app in a host-managed session | [Refs](#runtime-modes) exposes only snapshot, actions and scroll. |

[Compare measured performance](#performance-comparison) or [see all plugin options](#plugin-reference).

### Start Focused on a prepared device

Run both commands from the same project directory. The server resolves plugin
packages from that directory, so a copy in the `npx` cache alone is insufficient.

```sh
npm install appium-mcp
npx appium-mcp --plugin appium-mcp/experimental/agent-focused
```

For Compact, replace `agent-focused` with `agent-compact`.

### Local and remote sessions

Focused and Compact work with embedded drivers and remote Appium sessions.
Keep the session in `NATIVE_APP`. For remote UiAutomator2 or XCUITest,
make sure the session reports its `automationName` and the server supports
the driver's [native commands](#platform-behavior).

- **Local:** Follow the [device setup steps](getting-started.md#start-a-session).
  Use Compact if the agent needs to run those steps.
- **Remote:** Skip local device selection. Use a [trusted Appium URL](security.md#remote-server-security-and-trust-model).
  For example, to connect to an existing session, call `appium_session_management` with
  `{"action":"attach","remoteServerUrl":"http://127.0.0.1:4723","sessionId":"<session ID>"}`.
  Replace the URL and ID with your own. For a new session, use
  [create with explicit capabilities](sessions.md#remote-appium-ci-and-device-farms).

Call [`appium_agent_snapshot`](#interact-with-a-screen) with the session ID to inspect
the screen. When finished, detach from an existing session or delete one you created.
With Refs, the host handles both connection and cleanup.

## Interact with a screen

1. Call `appium_agent_snapshot` with `{}` for the active session, or pass `sessionId`. The response contains a `snapshot` ID and `rows` in source order. Each row has a role and label, with an optional checked state. Compact and focused modes report a boolean for iOS switches and Android checkable controls when known, for example `["Switch","Trip alerts",false]`. Its zero-based index is the ref.
2. Pass the snapshot ID and ref to the action tool for the same session. For example, if `Travel pass` is row 1, call `appium_agent_actions` with the following arguments.

   ```json
   {"snapshot":"<snapshot ID>","steps":[{"action":"double_tap","ref":1}]}
   ```

3. Read the resulting observation and use its snapshot ID and refs for the next action. When a tap reveals a new screen, choose the next target from that response. In compact mode, finish when the resulting controls or newly visible text confirm the requested outcome. For example, a new “Favorite saved” label can confirm a save even when there are no interactive rows. The `completed` count alone describes how many steps ran.

### Pinch zoom

Pass `{"action":"pinch_zoom","ref":0,"scale":2}` in `appium_agent_actions` to spread
two fingers on a visible control. Use `0.5` to pinch inward. Scale must be positive
and different from 1. It describes the change in finger separation, so the app
determines the resulting zoom. The tool resolves the live ref, sends both touch
pointers in one W3C Actions command and returns the observation after the batch.
Use `appium_perform_actions` in the full catalog for custom paths or timing.

### Long press

In compact mode, pass a single step such as `{"action":"long_press","ref":2}` to `appium_agent_actions`. By default the plugin holds the bound element for two seconds using XCUITest’s `mobile: touchAndHold` or UiAutomator2’s `mobile: longClickGesture`. A successful hold returns an observation, so you can choose a menu item or confirm a dialog using its new ref. If the driver loses the response, inspect the UI before repeating the gesture.

To try an 800 ms hold on a prepared device, set `APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD=true`
when starting the server with `agent-compact` or `agent-focused`. Test the app’s
recognizer and the device’s touch-and-hold delay first. On an Android emulator
with a 1,500 ms delay, an 800 ms hold selected the route like a tap. The
standard `appium_gesture` tool accepts an explicit duration in milliseconds.

### Text entry and scrolling

`appium_agent_actions` accepts one to eight ordered steps from the same starting snapshot. Both actions and compact modes support `tap`, `double_tap`, `clear` and `type`. Compact mode also supports `long_press`. To replace an existing value, clear the field before typing. This example replaces the value in row 0 and taps Submit in row 1.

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

`appium_agent_scroll` accepts a snapshot ID and a `direction` of `up` or `down`. It scrolls once by default. Pass `untilLabel` to check the live screen first and scroll up to four times for an exact match. Compact and focused modes stop early after two consecutive gestures leave the returned source unchanged. If identical items repeat or the view is still loading, inspect the result and scroll again if needed.

On UiAutomator2, compact and focused scrolls wait 300 ms after releasing the pointer so an immediate tap is less likely to stop a moving list. Check the resulting screen to confirm the selection. The response includes the number of `scrolls` and a new observation.

### Single and batched taps

In modes that expose `appium_agent_tap`, send `{"snapshot":"<snapshot ID>","ref":1}` to tap one target and receive a diff. For `appium_agent_batch_tap`, send `{"snapshot":"<snapshot ID>","refs":[0,2]}`. The batch accepts one to eight ordered refs from the initial screen. A successful batch returns one diff and the number of `completed` taps.

## Interpret observations and recover after a failure

A full response contains `{snapshot, rows}`. Replace all cached rows, including when the array is empty. For a diff containing `{snapshot, base, length, updates}`, verify that `base` matches the cached snapshot ID, resize the rows to `length`, then apply each `[index, row]` update. With a base, compact mode chooses the smaller serialized UTF-8 response and the other modes return a diff. To observe again, pass the latest ID as `since` to `appium_agent_snapshot`. Omit `since` for a full snapshot.

Refs belong to one session, native context and snapshot generation. Each accepted observation replaces the generation. A second experimental call on a busy session returns a busy error. Before starting a multi-step request, the plugin binds every target to one live WebDriver element. It resolves the first target last, checks the session before each action and verifies the original element ID again for every subsequent step. After editing an Android field identified by resource ID or content description, revalidation can omit its old text while retaining the other selector predicates and the bound ID. A field identified only by its previous text may require a fresh snapshot.

Execution stops on the first failure. Confirmed actions remain applied. If dispatch times out or the following observation fails, inspect the reported progress and take a full snapshot before deciding whether to retry. The device may still be animating when observed.

## Write a standalone Appium test with Focused

Use Focused when you want a coding agent to explore a native app and write a
test you can run in CI. Both Focused and fixed Refs support navigation with
screen references. Focused also provides `appium_get_page_source` and
`appium_find_element` so the agent can inspect and check locators on each
screen before moving on.

Snapshot IDs and numeric refs belong to the current observation. A row such
as `["Button", "Confirm trip"]` identifies a control for the next action,
but its label may differ from its accessibility ID. Check the locator
against the live app before using it in the test. Use demo data and limit
page source requests to screens where you need them, since the source can
include sensitive text.

For example, start a demo travel app on its destination screen and give
Codex or another coding agent this prompt. Adapt the task and expected
message to your app.

```text
Use Appium MCP in Focused mode to book a simulated trip to Lake Kawaguchi
on the 08:30 Express. Confirm the trip and verify that “Trip booked!” appears.

Use snapshots and ref actions to explore. On each screen, inspect the page
source as needed and use appium_find_element to check that each locator
targets the intended element. Prefer stable accessibility IDs or resource IDs.

Write a standalone WebdriverIO test using this project's Appium configuration.
Use condition-based waits and assert the exact visible confirmation text.
Avoid coordinates, fixed sleeps, snapshot IDs and refs.

Restore the initial app state and run the test with the project's test runner.
Report the command and result, or explain what prevented you from running it.
```

The coding agent needs workspace access to write the test and permission to
run the project's test command. Once generated, the test uses your Appium
driver and test runner directly. It can run without MCP or an LLM.

## Performance comparison

Among the three Appium MCP catalogs in the [Travel preferences benchmark](https://github.com/appium/appium-mcp/blob/3743e3baeaeeac3ff4ee3cecddab42c8ea282c86/evals/mobile-workflows/results/five-providers/README.md),
**Focused took the least total time and Refs used the fewest tokens.** Both passed all
12 attempts. Compared with Standard, Focused took 42.7% less time and used 47.5% fewer tokens.

| Catalog | Tools | Android passed | iOS passed | Total agent time | Total model tokens | MCP calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Standard | 32 | 6/6 | 4/6 | 442.83 s | 3,383,130 | 184 |
| **Focused** | 13 | 6/6 | 6/6 | **253.80 s** | 1,774,795 | 60 |
| Refs | 3 | 6/6 | 6/6 | 277.51 s | **1,368,062** | 59 |

In this local run, Codex ran six tasks once per platform using Appium MCP 3.2.0 and `gpt-6.2-sol` at low reasoning effort.
Totals include failed attempts and retries within a turn. Time excludes server and device
setup. Tokens include cached input and output. Remote latency, `agent-compact` and `auto` were not measured.
See [more benchmarks](experimental-agent-results.md) for other apps and catalog versions.

## Plugin reference

Load one plugin at startup using `appium-mcp/experimental/<plugin>`.
**Compact and Focused add the same three agent tools.** Compact keeps all standard tools
available. Focused restricts them to [ten built-ins](#focused-catalog).

The plugin and runtime tables use the default Appium MCP 3.3.7 catalog.
Agent tool names omit the `appium_agent_` prefix. Optional tools, other plugins and host policies can change the counts.
Check `tools/list` for the tools your server exposes.

| Startup plugin | Additional agent tools | Available standard tools | Total tools | Recommended use case |
| --- | --- | --- | ---: | --- |
| None (Standard) | None | All 32 | 32 | Use standard Appium commands without screen references. |
| `agent-focused` | `snapshot`, `actions`, `scroll` | [10 selected](#focused-catalog) | **13** | **Recommended** for autonomous tasks on a prepared device. |
| `agent-compact` | `snapshot`, `actions`, `scroll` | All 32 | 35 | Let the agent discover devices, prepare them and complete UI tasks. |
| `agent-ui` | `snapshot`, `tap` | All 32 | 34 | Inspect the screen after each tap. |
| `agent-batch` | `snapshot`, `tap`, `batch_tap` | All 32 | 35 | Tap up to eight targets from one screen and observe once. |
| `agent-actions` | `snapshot`, `tap`, `batch_tap`, `actions`, `scroll` | All 32 | 37 | Combine form entry and scrolling with dedicated tap and batch tools. |

For an active session managed by your host, see [runtime modes](#runtime-modes) for `refs` and `auto`.

From the root of a built checkout, start the recommended plugin with

```sh
node packages/appium-mcp/dist/index.js --plugin ./packages/appium-mcp/dist/experimental/agent-focused.js
```

When registering the server in an MCP client with a different working directory, use absolute paths to the entry point and plugin. [CLI plugin loading](plugins.md#load-plugins-from-the-command-line)

### Focused catalog

Use `npx appium-mcp --plugin appium-mcp/experimental/agent-focused` on a prepared
device. This profile includes the three compact tools and ten built-ins, all
with the usual `appium_` prefix. These are `session_management`, `app_lifecycle`, `context`,
`alert`, `mobile_keyboard`, `screenshot`, `get_page_source`, `find_element`,
`gesture` and `perform_actions`. Supply the selected device and session capabilities to the agent when
starting a session. For device discovery, simulator preparation, or operations
outside that list, use the full `agent-compact` catalog.

Use `appium_gesture` with `pinch_zoom` for a standard pinch. For a rotation or
three-finger swipe, send one touch pointer per finger in a single
`appium_perform_actions` call. After either tool, take a fresh
`appium_agent_snapshot` before using refs again.

The profile uses [`getToolAllowlist()`](plugins.md#restrict-tool-registration) to filter tools during server registration. A host policy
can further restrict that list. The same list applies to tools registered by other plugins.

## Host integration

### Optional observations in an embedded host

Hosts that construct the plugin directly can opt into three independent features.
The CLI profile keeps its existing 13 tools by default.

```js
import AgentFocusedPlugin from 'appium-mcp/experimental/agent-focused';

const plugin = new AgentFocusedPlugin({
  iosTextInput: true,
  iosInputRefs: true,
  observeGestures: true,
});
```

- `iosTextInput` adds `appium_agent_type`. Focus a non-secure native iOS text
  input first. Pass `text` to insert, or also pass `replace: true` to clear first.
  The response compares the entire resulting value with the supplied string.
  Inserting into existing text can legitimately return `different`. Inspect the
  screen before retrying if the value differs or readback is unavailable.
- `iosInputRefs` uses a placeholder to identify an otherwise unlabeled iOS
  text or search field when the placeholder identifies a unique control.
- `observeGestures` appends a snapshot to successful gesture and pointer action
  results when available. Use its new snapshot ID for subsequent refs. A screen
  in transition may still need another observation. If the result has no
  snapshot, request one before using refs.

### Runtime modes

These modes select which tools the agent can use. For example, `refs` exposes only the
three agent tools. Use the [client helper](#switch-tools-between-model-turns) with
`agent-compact` or [switch the server catalog](#switch-the-server-catalog-at-runtime)
with `createAgentServer`. Only the server supports `auto`.

| Mode | Visible agent tools | Available standard tools | Total tools | Recommended use case |
| --- | --- | --- | ---: | --- |
| `off` | None | All 32 | 32 | Discover and prepare devices. |
| `refs` | `snapshot`, `actions`, `scroll` | None | 3 | Navigate an active session with the smallest catalog. |
| `interaction` | `snapshot`, `actions`, `scroll` | 3 (`appium_alert`, `appium_mobile_keyboard`, `appium_screenshot`) | 6 | Handle dialogs, dismiss the keyboard or capture a screen. |
| `focused` | `snapshot`, `actions`, `scroll` | [10 selected](#focused-catalog) | 13 | Manage sessions and apps or use gestures and inspection tools. |
| `auto` | `snapshot`, `actions`, `scroll` | None initially, then 10 | 3 → 13 | [Expand from Refs to Focused](#automatic-fallback-for-a-dedicated-server) when the client can refresh its tool list. |

The client helper can only select tools it discovered. If the host enables
`appium_agent_type`, the helper also includes it in `focused`.

### Switch tools between model turns

If you control the MCP client, start the server once with `agent-compact`. Keep
the full list returned by `tools/list` and choose a subset for each model turn.
The client can switch modes without reconnecting or losing the Appium session.

```ts
import {selectAgentTools} from 'appium-mcp/experimental/agent-tools';

const {tools} = await client.listTools();
const setup = selectAgentTools(tools, 'off');
const navigation = selectAgentTools(tools, 'refs');
const fallback = selectAgentTools(tools, 'focused');
```

Pass the selected definitions to your model and dispatch only calls from that
selection. Use the original list for each switch. Collect all pages if the
server paginates, and refresh the list when the server reports a change.
Start with `refs` when a session already exists. Expand to `interaction` for
system alerts, keyboard dismissal or a screenshot. After using standard tools
to change the screen, take a fresh snapshot before using refs again. Built-in
gestures, text entry, context switches, alert responses and app changes
invalidate old refs even if the command fails.

This helper filters model input. It leaves the server's registered tools and
permissions unchanged. A client connected to `agent-focused` can only select
from its restricted catalog. Clients with a fixed tool list can choose the
startup profiles above.

### Switch the server catalog at runtime

When you control the server host, use `createAgentServer` to change the tools
available to **all connected clients**. Start in `off` for device setup. Once a
session exists, the host can call `server.setMode('refs')` for native interaction
and `server.setMode('off')` to restore standard tools. Both calls keep the MCP
connection and Appium session open. The host can also select `interaction` or
`focused` from the [runtime modes table](#runtime-modes).

#### Automatic fallback for a dedicated server

Call `server.setMode('auto')` at the start of a task on an active session.
The server starts with `refs` and expands to `focused` when it observes any of the following.

- A plain snapshot has no controls or eligible status text.
- Three consecutive plain snapshots in the same session show the same screen.
- A targeted scroll finishes without finding its label.
- Two attempts fail to resolve the same live selector before any action is dispatched.

A second read can confirm an outcome. Asking for a diff with `since` or
requesting status with `includeText` resets the read counter. The server
never automatically repeats an action.

The switch sends a tool-list change notification and retains the current
snapshot and driver session. The wider selection
stays in effect until the host calls `setMode` again. Call `setMode('auto')`
to reset retry history and return to three tools, or `setMode('off')` to
use standard tools. Fixed modes keep their existing behavior.

This opt-in policy applies to **every client** of the server. Use a dedicated
server per task or trust boundary. Clients that cache discovery for a whole
turn must refresh before the next turn to use the additional tools.
In testing, Codex CLI 0.172.0 needed a fresh connection to discover the
extra tools. Keep the Appium session open across disconnects if needed
with `APPIUM_MCP_ON_CLIENT_DISCONNECT=skip` and clean up the session
when the task ends.
`selectAgentTools` on the client continues to select a fixed catalog.

#### Manual switching

For example, this dedicated Node.js launcher toggles between standard tools
and the three native tools on `SIGHUP` on macOS or Linux. Save it as
`agent.mjs` and configure the client to run `node /absolute/path/to/agent.mjs`.
Send `kill -HUP <launcher-pid>` to this launcher between turns.

```js
import {configureStdioTransportLogging} from 'appium-mcp/core';
import {createAgentServer} from 'appium-mcp/experimental/agent-server';

configureStdioTransportLogging();
const server = await createAgentServer();
let mode = 'off';
process.on('SIGHUP', () => {
  mode = mode === 'off' ? 'refs' : 'off';
  server.setMode(mode);
});
await server.start({transportType: 'stdio'});
```

The factory includes the compact plugin. Pass host restrictions in `policy`
at creation time. Every selection uses only tools admitted at startup. Invalid
or empty selections throw and leave the previous catalog intact. A hidden tool
cannot be invoked by name. An action already in progress can finish.

Clients must refresh `tools/list` on `notifications/tools/list_changed`.
The host publishes the new selection once, including when switching between
disjoint catalogs. Selecting the same tools after policy filtering sends no
notification. Each tool keeps its original access checks when it returns.
Only the host chooses the switching policy. With automatic fallback enabled, a request from one client can expand discovery for all clients.
[Tool discovery rules](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
For independent choices on a shared server, use the client helper above.

## Platform behavior

The snapshot includes named controls and skips decorative nodes, hidden or disabled subtrees and duplicate selectors. XCUITest reads WDA's JSON tree with `mobile: source` and per-request `excludedAttributes` to omit unused attributes such as frames and accessibility flags. Compact observations retain traits to identify selected controls. Visibility and enabled state are retained, and layout containers are traversed to reach controls. Other drivers use their XML page source.

On XCUITest and UiAutomator2, compact and focused observations can include up to three standalone labels in `text`. Actions, scrolls that moved at least once and snapshots with `since` report newly visible labels. Use `since` to catch a delayed status message. A fresh snapshot with no controls includes the first eligible labels, so a client can read a text-only result without fetching the full source. For example, a result screen can return `"rows": [], "text": ["Favorite saved"]`. These strings carry no refs. The plugin normalizes whitespace, limits each label to 96 UTF-16 code units, removes duplicates and preserves source order. It skips longer labels, duplicates of control rows, and text inside recognized input fields or keyboard subtrees. On Android, the plugin reads the `text` attribute of displayed, noninteractive `android.widget.TextView` elements from the XML already used for the observation. It skips input hints, password and editable subtrees, text-entry keys, and recognizable native input-method containers. A standalone snapshot establishes the baseline. A dialog title such as “Pin Route 3?” identifies the confirmation prompt. Returning to the list after tapping Confirm shows navigation. Verifying the pinned state on screen requires a separate indicator in the app.

With compact snapshots, pass `{"includeText":true}` to see up to three
eligible status labels even when they were present before. This uses the
same filtering and size limits as the feedback above. It works within the
three-tool catalog. It does not return raw XML.

After a compact Android tap, a blank result, a fragment of the previous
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

For iOS compact refs, a native XCUITest class chain checks the type, available name and label, visibility, enabled state and each ancestor up to the application. The match must be unique across the app. Supported roles include buttons, text fields, search fields, secure text fields, switches, cells, links, checkboxes and radio buttons. Localized labels and punctuation are supported. The plugin falls back to guarded XPath for depths outside 1–16, identity strings over 96 UTF-16 code units or containing unsupported characters, and inconclusive or unsupported class-chain queries. [XCUITest locator strategies and speed rankings](https://appium.github.io/appium-xcuitest-driver/latest/reference/locator-strategies/)

A ref-based double-tap uses `mobile: doubleTap` with the bound element ID on XCUITest. Android uses the center of the element's rectangle and a W3C touch sequence. The iOS fixture uses a native UIKit recognizer. JavaScript-bridged recognizers may process these sequences differently.

## Reproduce the benchmarks

Run the fixture benchmarks from the repository root with a supported Node.js version.

```sh
npm install
npm run build
npm ci --prefix evals/agent-ui
node evals/agent-ui/benchmark.mjs
node evals/agent-ui/benchmark.mjs --batch
node evals/agent-ui/benchmark.mjs --form
node evals/agent-ui/batch-matrix.mjs
node evals/agent-ui/profile-tokens.mjs --focused
```

The profile check compares each host selection with the corresponding tools
from stdio discovery. Its in-memory client fetches the list on every notification.
It reports initial instruction tokens separately from the bytes returned by six
catalog refreshes.

The batch matrix starts with eight named buttons and requests 1, 2, 4 or 8 taps, with 0 or 2 ms of simulated delay per backend command. The stable case keeps the layout and IDs. The reorder case reverses the rows after each tap and preserves IDs. The replace case assigns a new WebDriver ID to the second target after the first tap while retaining its label. A multi-tap batch must stop after one confirmed click. Separate calls can use the new snapshot.

The fixture verifies click IDs, order and final rows and exits nonzero on unexpected results. Each JSON line summarizes one scenario and mode over 20 measured trials after two warm-ups, with alternating mode order. Metric pairs give nearest-rank p50 and p95. `totalMs` runs from the initial snapshot through the last response, including client diff application on success. Setup, counter reads and tokenization are outside the timer. Check `stopped` for confirmed early stops when comparing latency.

In a source checkout, `evals/README.md` covers simulator and emulator setup, model settings and scoring. The [recorded agent workflow comparison](https://github.com/appium/appium-mcp/blob/9579e662ad194e717519f85995578dabda27af17/evals/README.md#same-flow-comparison-across-three-mcp-providers) links to per-attempt results.
