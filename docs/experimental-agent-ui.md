# Operate an app with agent tools

<a id="experimental-agent-ui-interactions"></a>

## Choose a mode

<a id="refs-or-focused"></a>
<a id="plugin-reference"></a>

On a prepared device, start with **Refs**. Choose **Auto** for automatic fallback
if your client refreshes its tool list. Start with **Focused** if you already
need app lifecycle, context switching, screenshots or additional gestures.
All three can manage sessions.

| Startup choice | Default tools | When to use it |
| --- | ---: | --- |
| [`agent-refs`](#start-standalone-refs) | 5 | Run a user flow using snapshots, ref actions and scrolling. |
| [`agent-auto`](#start-auto) | 5 → 15 | Start with Refs and expand to Focused when navigation stalls. |
| [`agent-focused`](#start-focused-on-a-prepared-device) | 15 | Use all five Refs tools plus [ten additional tools](#focused-catalog). |
| [`agent-recording`](#record-and-replay-native-actions) | 16 | Add session-local native action recording and strict replay to Focused. |
| [`agent-trace`](agent-trace.md) | 39 | Combine standard tools, ref operations and runner diagnostics. |
| [Standard](#device-setup) (no plugin) | 32 | Discover devices and use standard Appium commands. |

Choose one agent profile per server.
Optional tools and server policies can change these counts. Check `tools/list` for your server.

Install once in the project directory. Run one of the following commands from that
directory so the CLI can [resolve the plugin](plugins.md#load-plugins-from-the-command-line).

```sh
npm install appium-mcp
```

### Start standalone Refs

```sh
npx appium-mcp --plugin appium-mcp/experimental/agent-refs
```

| Tool | What the agent can do |
| --- | --- |
| `appium_session_management` | Create, attach, list, select, detach or delete sessions |
| `appium_agent_snapshot` | Read the screen and get short references to controls |
| `appium_agent_actions` | Act on refs and read the resulting screen in the same call |
| `appium_agent_scroll` | Scroll once or look for a label |
| `appium_agent_tap_sequence` | [Follow a known Android path](#follow-a-known-android-path) across screens |

Set the target app in the session capabilities or open it before attaching.
For example, Refs can launch an iOS app at session creation with `appium:bundleId`.
To terminate and reactivate it during the same session, use Focused.

### Follow a known Android path

Use `appium_agent_tap_sequence` in a native UiAutomator2 session with
`appium:appPackage` set. For example, open a settings page and check its heading.

```json
{"labels":["Settings","Appearance"],"untilLabel":"Theme"}
```

Supply 1–8 labels (up to 160 characters each) and an optional final
`untilLabel` (up to 96 characters). No starting snapshot is required.
Before each tap, the tool reads fresh XML and matches a unique control
by its exact label or the title before a newline or comma followed by a space.
It retries missing controls with up to three extra reads.

Inspect the final rows, text and any `matchedLabel` for evidence.
`completed` counts taps. A `stopped` reason and current snapshot indicate a
partial path, for example when a selector repeats, a label is ambiguous,
or a different package or known dialog marker appears. Inspect the screen
before continuing. Never replay a path after an uncertain tap.

Custom dialogs may go undetected and the UI can change between lookup and
tap. Use individual actions for sensitive steps or choices that depend on
intermediate screens.

### Start Auto

```sh
npx appium-mcp --plugin appium-mcp/experimental/agent-auto
```

For a client that launches a stdio server, set the command to `npx` and
the arguments to `["appium-mcp", "--plugin", "appium-mcp/experimental/agent-auto"]`.
Run it in the project where you installed `appium-mcp`.

Use a dedicated server. Auto starts with the [five Refs tools](#start-standalone-refs).
Use `appium_session_management` to [create or attach a session](#local-and-remote-sessions).
When [a fallback condition](agent-host.md#when-auto-expands) occurs, the server keeps the
session open and publishes the Focused tools for every connected client.
It never retries an action.

Your client must refresh `tools/list` on `notifications/tools/list_changed`.
If it caches tools for the entire session, start with Focused instead.
The CLI stays in Focused until the server process exits. To return to Refs
without restarting, use the [host API](agent-host.md#switch-the-server-catalog-at-runtime).

To check fallback on a fresh Auto server, open a screen with visible controls.
Call `appium_agent_snapshot` with `{}` three times without changing the screen.
After the third identical observation, refresh `tools/list`. With default settings,
the list grows from 5 to 15 tools and includes `appium_screenshot`.

### Start Focused on a prepared device

```sh
npx appium-mcp --plugin appium-mcp/experimental/agent-focused
```

Try native refs first for a WKWebView. For DOM access, switch with `appium_context`
and [inspect the WebView](agent-snapshots.md#inspect-changes-in-a-webview).
If only `NATIVE_APP` appears, [check again after the page loads](experimental-agent-results.md#roam-on-ios-simulator).
Return to `NATIVE_APP` and take a fresh snapshot before using native refs again.

### Local and remote sessions

Pass one of the following examples to `appium_session_management`, replacing
the placeholders. Refs, Auto and Focused assume the device is ready. If it needs
setup, follow the [device setup options](#device-setup) below. Device selections do not carry over between processes.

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

## Stability assessment for native test authoring

Keep native test authoring experimental and opt-in. A project can use it
today on a prepared test device with a pinned MCP version. Discover options
with `tools/list` and rerun the [contract and behavior checks](https://github.com/appium/appium-mcp/blob/main/evals/agent-ui/AUTHORING.md#native-test-authoring-and-repair)
when changing versions. The default catalog remains unchanged.

| Surface | Evidence available | Recommendation |
| --- | --- | --- |
| Snapshot verification and comparison | Android release repair, iOS Settings repair and unchanged Markor locator | First candidate for stabilization. Preserve the single-label input, nullable checks and comparison outcomes. |
| Tap and edit evidence | Native device checks and real client runs on simulated UI | Keep opt-in. Android IDs and iOS names differ in provenance. A verified match applies only to the observed screen. |
| Gesture endpoints, anchors and watch conditions | Targeted dispatch and observation tests | Keep experimental until repeated device runs cover failure and recovery on both platforms. |
| Trace history and replay | Bounded history, session-scoped controls and separate recording rules | Keep separate. Authoring retains selector data. Replay masks selectors and has its own versioned format. |

Android and iOS Settings exercise real selector changes across OS releases.
UiAutomator2 startup and system dialogs can interrupt these runs. On iOS, the
About cell became a button between 26.5 and 27.0. A separate repeated
check injects a missing identifier on a single build.
Two real Markor releases on the same Android image
exercised a changed destination. The agent preserved the original expected
outcome by leaving the test alone. These runs cover different risks.

In the WebdriverIO accessibility spec, a Motion cell and button share
both the display label and the identifier. The identifier alone cannot
justify a repair. The agent requests a role-scoped identifier check
and a verified tap. The evaluation checks the source rows, matching ref,
predicate and destination, then reruns the original assertion in WebdriverIO.

Before proposing promotion, repeat the same tasks on independent images
and apps, record setup failures separately from wrong repairs, and test
that changes in the expected outcome leave the assertion intact. Include
more release pairs and additional client projects. Review the privacy of captured labels and identifier fallbacks before enabling any
new default. Preserve the ability to run the resulting tests without MCP.

The [device evaluations](https://github.com/appium/appium-mcp/blob/main/evals/agent-ui/AUTHORING.md#repeated-android-release-checks)
exercise a small set of English screens. The scripted tasks constrain code
shape and locator choice. They show how the selected tasks behaved.
General reliability remains unmeasured. The agent owns source edits and
client-specific code generation.

## Interact with a screen

1. Call `appium_agent_snapshot` with `{}` for the active session, or pass `sessionId`. The response contains a `snapshot` ID and `rows` in source order. Each row has a role and label, with an optional checked state. Snapshots report a boolean for iOS switches and Android checkable controls when known, for example `["Switch","Trip alerts",false]`. Its zero-based index is the ref.
2. Pass the snapshot ID and ref to the action tool for the same session. For example, if `Travel pass` is row 1, call `appium_agent_actions` with the following arguments.

   ```json
   {"snapshot":"<snapshot ID>","steps":[{"action":"double_tap","ref":1}]}
   ```

3. Read the resulting observation and use its snapshot ID and refs for the next action. When a tap reveals a new screen, choose the next target from that response. Finish when the resulting controls or newly visible text confirm the requested outcome. For example, a new “Favorite saved” label can confirm a save even when there are no interactive rows. The `completed` count alone describes how many steps ran.

### Wait for a result after actions

When you know the destination label, set `untilLabel` on `appium_agent_actions`.
Choose a label absent from the starting screen.

```json
{"snapshot":"<snapshot ID>","steps":[{"action":"double_tap","ref":1}],"untilLabel":"Trip details"}
```

The tool runs the batch once and checks the resulting screen for an exact compact row
or status label. If absent, it reads again after 180 ms and, if needed, after another
360 ms. It never repeats the steps. The response includes the last observation and
`targetReached`, even when the matched status falls outside the three returned text labels.
A match confirms presence only. If `targetReached` is false, inspect the latest state
before deciding what to do. The app may still be processing the action.

On Android, actions and snapshots with `untilLabel` can also return
`"matchedLabel":{"value":"Saved","source":"content-desc"}` for an exact status
match. The source is `text` for a compact static label, even if the three-label
limit omits it. Some apps expose a status only as the accessibility description
of a visible, noninteractive `android.view.View` leaf. In that case the source is
`content-desc`. A description can differ from the text drawn on screen.
This lookup creates no tap ref and does not change scroll or watch matching.

If feedback can arrive late, pass the same `untilLabel` to `appium_agent_snapshot`.
Pass the snapshot ID returned by the action as `since` to request a diff.
The tool can still return full rows when they are smaller.

```json
{"since":"<latest snapshot ID>","untilLabel":"Trip details","includeText":true}
```

The snapshot checks immediately. If the label is absent, it waits 2.5 seconds and
reads once more without repeating the action. It returns the latest refs and
`targetReached`. A false result means the label was not observed during those
reads. The action may still succeed later. Omit `untilLabel` for an ordinary
single read. WebView timeline snapshots do not support this option.

### Watch a state change or brief feedback

Use `watch` on `appium_agent_actions` or `appium_agent_snapshot` when the
final screen alone cannot answer the question. For example, the screen
may already say Saved before the action.

```json
{"snapshot":"<snapshot ID>","steps":[{"action":"tap","ref":0}],"watch":{"label":"Saved","until":"appeared","ms":2000}}
```

The tool samples one exact compact label. `before` is the state in the
supplied baseline (the action snapshot or `since`). `transitions` contains
the first sample and subsequent changes as pairs of elapsed milliseconds
and observed state. Times start when observation begins after the batch.
Only the final screen provides refs. For example, a return to Saved can
look like this, with the final rows omitted here.

```json
{"before":"present","transitions":[[80,"absent"],[1180,"present"]],"elapsedMs":1180,"targetReached":true}
```

| Goal | When sampling stops early |
| --- | --- |
| `present` | The label is observed |
| `appeared` / `gone` | The label changes from absent to present or vice versa, including across the baseline |
| `checked` / `unchecked` | A unique row has the corresponding boolean at index 2 |
| `actionable` | A single compact ref is available, including a switch with a known state |

Omit `until` to sample the full window for brief feedback such as
`"watch":{"label":"Network error","ms":2000}`. This returns the change
history without a success verdict. Set `ms: 0` to inspect once. The default
budget is 1500 ms and the maximum is 5000 ms. There are at most 12 reads.
An in-flight driver command can finish after the budget. In that case
the response includes the latest screen, but the late sample does not
count toward transitions or success. Zero requests one immediate read
without a deadline. Polling can miss
short-lived events or labels that the driver omits.

States describe the compact screen. An absent label may be filtered out.
An actionable ref can still be obscured or replaced before a tap.
Duplicate control labels produce `ambiguous`. A targeted UiAutomator2 read
can also report a visible disabled Android button by content description
as `disabled`, without giving it a ref. Ordinary snapshots omit these buttons
and duplicate controls from the rows but retain their label states for a
later watch. Enabling a visible button or resolving a duplicate alone does
not confirm `appeared`. Compare the reported state
with the expected postcondition before deciding whether to continue.
For test assertions, add `verifyLocator: true` (label) or
`verifyLocator: "identifier"` to an action batch with `watch.until` outside
recording. The returned `condition` contains the requested `until`, polling
budget `ms`, last in-budget state `observed` (null if none) and `target`.
A reached condition with a unique actionable row can supply a locator from
the resulting screen. Check both `unique` and `sameElement` before use.
A miss, disappearance or passive message yields no target. Use
`targetReached` for the watch outcome. Locator checks run afterward and
cannot establish that the condition remains true. Keep the original expected
label from the request when writing the test.

Use `watch` separately from `untilLabel` or WebView timelines.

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
On UiAutomator2 the fingers move along the visible control's diagonal to give
Android's scale detector more room. A small control may still be too short
to reach the device's minimum span. Check the app's zoom level after the gesture.
Use Focused for [custom gestures](#focused-catalog).

### Long press

Pass a single step such as `{"action":"long_press","ref":2}` to `appium_agent_actions`. By default the plugin holds the bound element for two seconds using XCUITest’s `mobile: touchAndHold` or UiAutomator2’s `mobile: longClickGesture`. A successful hold returns an observation, so you can choose a menu item or confirm a dialog using its new ref. If the driver loses the response, inspect the UI before repeating the gesture.

To try an 800 ms hold on a prepared device, set `APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD=true`
when starting the server with `agent-refs`, `agent-auto`, `agent-focused` or `agent-trace`. Test the app’s
recognizer and the device’s touch-and-hold delay first. On an Android emulator
with a 1,500 ms delay, an 800 ms hold selected the route like a tap. The
standard `appium_gesture` tool accepts an explicit duration in milliseconds.

### Record and replay native actions

On native XCUITest (iOS) and UiAutomator2 (Android), add `"includeLocator":true`
to `appium_agent_actions` for reusable locator candidates without a recorder.
Outside recording, `"includeLocator":"identifier"` checks the Android resource-id
or iOS name instead of a label, including gesture endpoints when requested.
It never falls back to a label. Missing or unsuitable identifiers give null
checks. Recording keeps its existing verification rules and hides selectors.
On Android, `"includeLocator":"identifier"` also returns `editLocators` for
completed `clear` and `type` steps outside recording. Each entry has `step`,
`action`, `locator`, `unique` and `sameElement`. A non-password EditText with
a usable resource-id costs one extra lookup. The entry never uses the field
value, hint or typed argument as a selector. Other response fields such as
snapshot rows can still contain text. Use demo data.

On iOS, use `"includeLocator":"identifier"` for the accessibility ID of a
TextField or SearchField. Only WDA's explicit `rawIdentifier` qualifies.
A missing ID, a display name alone or a secure field yields null checks.
With [iosInputRefs](agent-host.md#optional-observations-in-an-embedded-host),
`"includeLocator":true` can instead verify an otherwise unlabeled field by
its placeholder XPath. Both modes use one extra lookup per eligible edit.
Verify both checks before reusing the selector. Placeholders can be localized.
Edits still invalidate replay recordings.

For duplicate labels, use `locatorRole` with one exact `locatorFor` and
`verifyLocator:"identifier"` outside recording. Require a unique row after applying all requested fields. The lookup combines iOS type and name or Android class and
resource ID. There is no fallback to a bare identifier. A successful check
allows one `includeLocator:"verified"` tap on that ref in the current snapshot.
The ref must resolve to the same element ID and the combined selector must
still match only that element before dispatch. This cannot prevent a UI
change during the click. Check the outcome separately. Other capture modes
report evidence without requiring a match.

If the label, role and resource ID repeat on Android, add `locatorTitle`
with the exact visible text of a passive `android:id/title` TextView.
The clickable row must have a resource ID. The reader checks direct children
and up to two passive layout wrappers, including AndroidX CardView.
The live XPath requires a single title under that row. A missing or
ambiguous match never authorizes a verified tap. This is opt-in and
Android only. The title is part of the returned selector, so use public,
stable test data. Ordinary snapshots still omit indistinguishable refs.

On iOS, `locatorTitle` matches a visible Cell, NavigationBar, Toolbar
or SegmentedControl by exact label, falling back to its name only when
unlabeled. Require one matching container with an explicit native ID
equal to its name. Supported targets are Button, Switch, CheckBox,
RadioButton and Link. The target may be a direct child or sit under
up to two visible, enabled, anonymous Other elements. The lookup stops
at named wrappers, other controls, inputs and WebViews.

The live ref checks the label, ID and exact path. The reusable XPath
omits the container label so dates and times can change. Both lookups
use the observed wrapper depth. An unscoped class chain could bind a
different control and is skipped. Verify the outcome separately. For
example, check the switch state after a tap before taking another action.

Each `tapLocators` entry identifies a completed tap by zero-based step index.
The candidate comes from the starting snapshot and ref. Label-based
iOS predicates include the role to distinguish a Button from
its StaticText. Each available candidate costs one additional `findElements`
before dispatch. With capture off there is no extra lookup or result field.

```json
{"step":0,"locator":{"strategy":"accessibility id","selector":"Next"},"unique":true,"sameElement":true}
```

`unique` reports exactly one live match. `sameElement` compares its WebDriver
ID with the resolved ref. A null field means unavailable or unverified. A
candidate failure does not change the original ref tap. Both checks must
pass to save or replay a tap. This verifies identity at lookup time only.

To keep a reusable path, start the recording catalog on a prepared device.

```sh
npx appium-mcp --plugin appium-mcp/experimental/agent-recording
```

Use `appium_agent_recording` with the same optional `sessionId` as your
snapshot and actions. No list of labels is needed.

1. Send `{"action":"start"}`. Use snapshots and `appium_agent_actions`
   with `tap`, `double_tap`, `long_press`, `drag` or `pinch_zoom` on XCUITest
   or UiAutomator2. You can mix these steps in a single batch.
   The recorder verifies candidates automatically. For completed taps only,
   `tapLocators` reports `unique` and `sameElement` with `locator:null` even
   when `includeLocator` is set. Selectors may contain private data.
2. Send `{"action":"stop","visibleText":"Done"}` to check exact status
   text in the latest native snapshot. The reader normalizes whitespace
   and excludes control labels. Stop does not refresh the screen.
3. Send `{"action":"export"}` and save the returned JSON on the client.
   Use `{"action":"clear"}` to discard the recording before starting another.
4. Reset the app to its starting screen. Call the same tool with
   `action: "replay"` and the complete exported object as `record`.
   A successful replay returns the completed count and `matched:true`.

By default the plugin generates a random in-memory key. Reuse the same
plugin instance across sessions. For replay after a restart or in another
server, provision the same random 32-byte key as 64 hexadecimal characters
in `APPIUM_MCP_RECORDING_KEY` before recording and replay. Keep it separate
from exports, tool arguments and logs. Losing the key requires re-recording.
The server never writes the key to disk.

Tap-only exports keep the version 2 format and remain replayable.
Each target uses HMAC-SHA-256 tags over the recording nonce, step index,
role, attribute, exact value, secondary native identifier (Android resource
ID or iOS name), displayed row and checked state when available. A changed
selection or toggle state stops replay before that action. The completion
text has its own tag.

Any other supported gesture makes the export version 3. Each step stores
its action and a target tag. A drag uses `target` for the source and a
separate `destination` tag for the drop. A long press stores its effective
`durationMs` (800 or 2000), even if the replay server has a different
short-hold setting. A pinch stores its positive, non-unit `scale`. Replay
uses fresh geometry. Version 2 readers cannot replay version 3 records.

Recording adds one locator lookup per eligible endpoint. Each step after
the first in a batch shares one fresh screen read across its endpoints.
A missing or ambiguous target
or a failed read invalidates the recording without retrying the action.
A seal covers the full ordered sequence of actions, endpoint roles and
parameters along with the platform and completion tag.
The server rejects legacy plaintext v1 exports, incomplete records,
wrong keys and changes to this payload before dispatching any action.
Re-record exports made by earlier experimental builds without state checks.
Replay computes tags from live controls and requires one matching control
and a unique locator matching each resolved ref. It never executes supplied
selectors. Android can re-read a transitioning screen before the next tap.
The final assertion may repeat reads. Replay never retries an action or uses
a model to repair a path. Inspect the screen on error.

One recording per live session holds up to 32 steps. Editable and password
fields have no reusable locator. Recording and replay exclude digit-only
labels, Android text entry keys and Android controls with digit-only text
even when their spoken description differs. Typing, unsupported actions,
stale refs, unverified or uncertain actions, overflow and failed assertions
invalidate the recording. Export may include a confirmed prefix. The recording stores
no plaintext labels, assertions, typed values, driver IDs, source, errors
or snapshots. Ordinary screen responses, driver logs, telemetry and client
history are separate and can contain text. Use public assertion arguments.
Protect recordings as replayable actions. Custom keypads with nonnumeric
labels can still encode an input sequence. Stop recording before entering
credentials. Only replay on the intended app and device. The server checks
the platform and native context but does not identify or launch the app.
For diagnostic histories use [Trace](agent-trace.md).

### Reusing gestures in tests

See [Author and repair native tests](generate-tests.md#author-and-repair-native-tests-with-agent-tools)
for the agent workflow across client languages.

Set `includeGesture: true` on `appium_agent_actions` when generating a test.

```json
{"snapshot":"<snapshot ID>","steps":[{"action":"drag","ref":0,"toRef":1}],"includeGesture":true}
```

For test authoring outside recording, also set `includeLocator: true`.
The response adds `gestureLocators` for completed native gestures, keyed by
zero-based `step`, `action` and `endpoint` (`target` and, for drag, `destination`).
Each eligible endpoint costs one extra lookup. Use a selector only when
`unique` and `sameElement` are both true. A partial failure can include
evidence for confirmed steps. Recording omits this array. Tap evidence
stays in `tapLocators`. Selectors may contain private text.

A successful full or diff response includes a `gestures` object with one description per requested gesture kind. For example, `gestures.drag` explains how to calculate both touch points from fresh element rectangles and how long to hold and move. Keep the step order, target locators and pinch scale from your test. Resolve each target again before using a formula and check the app's resulting state.

Drag and pinch use W3C touch actions. Double tap uses W3C except on XCUITest. Long press uses a native command. On UiAutomator2 its description also gives a W3C alternative to try separately. Recognition can differ by device and app. XCUITest descriptions for double tap and long press give the native command only.

The field is omitted by default and for batches containing only `tap`, `clear` or `type`. Descriptions require no extra driver calls.

<a id="text-entry-and-scrolling"></a>

### Text entry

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

### Scrolling

`appium_agent_scroll` accepts a snapshot ID and a `direction` of `up`, `down`, `left` or `right`. Choose the direction of the content you want to reveal. For example, the following request swipes left to look for a page to the right.

```json
{"snapshot":"<snapshot ID>","direction":"right","untilLabel":"Third"}
```

For a carousel, pass the ref of a wide visible card as `anchorRef`. The horizontal swipe runs at the center height of the visible part of the card. On Android, when display density is available, the swipe normally travels between 10% and 90% of the visible width. It uses 20% and 80% when multiple scrollable ancestors are exposed as independently accessible. It also moves the starting point inward if needed to leave 32 dp at the window edge for Back. This margin is an estimate and can differ from the device gesture area. Other platforms and sessions without density use 20% and 80%. Choose a card wide enough for the app to recognize a swipe. The tool rejects moves shorter than 10 screen units. With `untilLabel`, it reuses those coordinates for the entire call even when the card leaves the screen. Use a single swipe and a fresh anchor each time if the carousel itself can move or resize.

```json
{"snapshot":"<snapshot ID>","direction":"left","anchorRef":2,"untilLabel":"First"}
```

If a horizontal swipe moved the parent instead of a nested Android list, inspect the new rows and restore the child to view if needed. With UiAutomator2, you can then request one experimental swipe on a wide, visible child card using its **current** ref.

```json
{"snapshot":"<new snapshot ID>","direction":"right","anchorRef":2,"nestedSwipe":true}
```

This option requires display density and two independently accessible scroll containers in the anchor's hierarchy. It cannot be combined with `untilLabel`. The finger moves slightly right and back before the main swipe in either direction. This relies on fractional coordinates and Android touch thresholds that vary across devices and views. Check the returned rows for the intended item. The parent may still move. The server never retries automatically.

The tool scrolls once by default. Pass `untilLabel` to check the live screen first and scroll up to four times for an exact match. Scrolling stops early after two consecutive gestures leave the returned source unchanged. If identical items repeat or the view is still loading, inspect the result and scroll again if needed.

If the scroll ends without reaching `untilLabel`, the response includes `"targetReached": false`, even when the target row is present at the edge of the screen. Successful and untargeted scrolls omit this field.

In an Android WebView observed through `NATIVE_APP`, the driver can mark a card as displayed even when it is outside its carousel. Compact snapshots and `untilLabel` ignore elements fully outside a scrollable WebView ancestor's bounds. If bounds are missing or invalid, the driver’s visibility flags still apply.

Partially visible controls keep their snapshot refs. When scrolling left or right, `untilLabel` ignores a thin strip touching either horizontal edge of the scrollable area if its visible width is less than 2% of both the area's width and the control's visible height. This prevents a few pixels of a neighboring card from ending a scroll one page early.

On UiAutomator2, scrolls wait 300 ms after releasing the pointer so an immediate tap is less likely to stop a moving list. Check the resulting screen to confirm the selection. The response includes the number of `scrolls` and a new observation.

#### Reusing an anchored swipe in a test

For a horizontal swipe with `anchorRef`, request `includeLocator: true` for
the label or `includeLocator: "identifier"` for the native identifier. Check
both `anchorLocator.unique` and `anchorLocator.sameElement` before using the
selector. This checks the original anchor once against the element used for
geometry. Later swipes reuse the coordinates. Zero swipes and active recordings
omit this field. A failed check does not cancel the swipe.

Set `includeGesture: true` on a horizontal scroll with `anchorRef` to get a compact W3C touch description for test generation. The optional `gesture` string accompanies either a full snapshot or a diff. A scroll that already meets `untilLabel` omits it. No extra driver calls are needed.

```json
{"snapshot":"<snapshot ID>","direction":"left","anchorRef":2,"includeGesture":true}
```

The description gives the coordinate formulas for both reveal directions and the ordered moves and pauses in milliseconds. Use the visible anchor rectangle and window edges measured **before** the swipe. The formula names the density source used for that swipe. On Android, `pixelRatio` takes precedence over `dpi/160` (device screen density in dpi). UiAutomator2 can fall back to the default display’s `metrics.density`. A zero scale means no edge margin. Preserve fractional coordinates. For a multi-swipe `untilLabel` call, reuse the first rectangle for all `scrolls` in that call. The description explains the dispatched path. Check the resulting screen separately to verify which container moved.

For a `nestedSwipe` retry, use the updated anchor and request its own description. When exporting repeated walkthroughs, keep each distinct formula once and associate it with the corresponding steps. Treat descriptions as data, never as executable code.

### Single and batched taps

Use `appium_agent_actions` for one tap or up to eight ordered taps. For one tap, pass `{"snapshot":"<snapshot ID>","steps":[{"action":"tap","ref":1}]}`. To tap two controls already visible on the same screen, send both steps together.

```json
{"snapshot":"<snapshot ID>","steps":[{"action":"tap","ref":0},{"action":"tap","ref":2}]}
```

The response includes one observation and the number of completed steps. If the first tap opens a new screen, use its returned observation to choose the next ref in a separate call.

## Interpret observations and recover after a failure

Keep the latest snapshot for each session and context. Send one request at a time.

- **Full response** — Replace cached rows with `rows`, even when empty.
- **Diff** — Check that `base` matches your snapshot ID. Resize the rows to `length`, then apply each `[index, row]` in `updates`. If the IDs differ, request a full snapshot.
- **Failed action** — Check `completed` or the reported progress. Earlier steps remain applied. A timeout can hide a successful action. Read the screen before retrying.

Pass the latest ID as `since` to check for changes. Omit it for a full snapshot.
See [how refs are validated](agent-snapshots.md#snapshot-lifetime) and [how to read status text](agent-snapshots.md#read-status-text).

### When a batch stops before the next action

If a later lookup fails after a confirmed step, the error can include a fresh
`snapshot` and full `rows`. Use those refs to choose the next action. Skip
confirmed steps. When no snapshot is included, request a fresh one.

| Evidence | Recovery |
| --- | --- |
| Target was replaced (stale) | Verify that the new control still represents the intended target. |
| No matching control | Check for a changed label, delayed content or an offscreen target. |
| Multiple matches | Narrow the scope until the intended target is unique. |
| Possible screen transition | Check the destination before continuing. A different set of labels is a clue, not proof of navigation. |

MCP makes at most one extra observation for this lookup failure. It skips
automatic recovery snapshots for batches containing text entry or clearing,
and withholds them for editable rows or a changed session, window or context.
An unknown dispatch outcome still requires independent verification.

## Reference

### Focused catalog

On tvOS, full native snapshots and diffs include `focused`, the zero-based ref of the
focused control or `null` if no row represents it. Replace this value even when
`updates` is empty. In Focused, call `appium_mobile_press_key` with `{"key":"DOWN"}`,
then take a fresh snapshot without `since` before sending `SELECT`. A key press
invalidates earlier refs.

Focused adds ten tools to Refs. All names below use the `appium_` prefix.

| Task | Additional tools |
| --- | --- |
| Control the app or switch contexts | `app_lifecycle`, `context` |
| Handle dialogs, keyboards and remote buttons | `alert`, `mobile_keyboard`, `mobile_press_key` |
| Inspect the screen | `screenshot`, `get_page_source`, `find_element` |
| Perform custom gestures | `gesture`, `perform_actions` |

For a rotation or three-finger swipe, send one touch pointer per finger in a single
`appium_perform_actions` call. Take a fresh snapshot after a standard gesture.
[Registration policies](plugins.md#restrict-tool-registration) also apply to other plugins.

### Device setup

Use Standard (no plugin) to [discover devices and prepare a session](getting-started.md#start-a-session).
If you need screen refs after setup, choose a workflow that keeps the session available.

- **Embedded host** — Start [`createAgentServer`](agent-host.md#switch-the-server-catalog-at-runtime)
  in `off`, prepare the session and switch to `refs`, `focused` or `auto` in the same process.
- **Fixed CLI catalog** — Start [Trace](agent-trace.md) when the same server must expose
  all standard tools and the three UI tools. Trace also exposes three runner tools.
- **Prepared device** — Start Refs, Auto or Focused with explicit capabilities, or attach
  to a running remote session using its server URL and session ID.

### Migrating from Compact

The `appium-mcp/experimental/agent-compact` entry point has been removed.
Replace the plugin argument or import with [Refs](#start-standalone-refs) or
[Focused](#start-focused-on-a-prepared-device) for a prepared device.
If you relied on the full standard catalog, use one of the [device setup workflows](#device-setup).
The shared UI implementation is internal.

### Run from a built checkout

Run this command from the repository root.

```sh
node packages/appium-mcp/dist/index.js --plugin ./packages/appium-mcp/dist/experimental/agent-refs.js
```

When registering the server in an MCP client with a different working directory, use absolute paths to the entry point and plugin. [CLI plugin loading](plugins.md#load-plugins-from-the-command-line)

## Related guides

<a id="platform-behavior"></a>
<a id="request-locators-by-label"></a>
<a id="desktop-observations"></a>
<a id="mobile-observations"></a>
<a id="inspect-changes-in-a-webview"></a>

- [Look up locators](agent-snapshots.md#request-locators-by-label), read [mobile](agent-snapshots.md#mobile-observations) or [desktop](agent-snapshots.md#desktop-observations) snapshots, or [compare WebView states](agent-snapshots.md#inspect-changes-in-a-webview).

<a id="native-failure-evidence"></a>
<a id="save-a-failure-for-later-inspection"></a>
<a id="operation-history"></a>

- [Diagnose a failure](agent-trace.md#native-failure-evidence), [save a snapshot](agent-trace.md#save-a-failure-for-later-inspection) or [review operation history](agent-trace.md#operation-history).

<a id="write-a-standalone-appium-test-with-focused"></a>
<a id="performance-comparison"></a>
<a id="reproduce-the-benchmarks"></a>

- [Write a standalone Appium test](generate-tests.md#write-a-standalone-appium-test-with-focused).
- [Compare Roam and Travel measurements](experimental-agent-results.md) or [reproduce the benchmarks](experimental-agent-results.md#reproduce-the-benchmarks).

<a id="host-integration"></a>
<a id="optional-observations-in-an-embedded-host"></a>
<a id="runtime-modes"></a>
<a id="switch-tools-between-model-turns"></a>
<a id="switch-the-server-catalog-at-runtime"></a>
<a id="automatic-fallback-for-a-dedicated-server"></a>
<a id="manual-switching"></a>

- [Choose host tools per turn](agent-host.md#switch-tools-between-model-turns) or [switch server modes](agent-host.md#switch-the-server-catalog-at-runtime).
