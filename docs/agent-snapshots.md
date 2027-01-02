# Read agent snapshots

Use [the latest snapshot](experimental-agent-ui.md#interact-with-a-screen) to act on a control.
Use `locatorFor` to get a candidate selector for a test or `includeText` to check an on-screen message.
For a previous failure, [inspect the saved snapshot](agent-trace.md#save-a-failure-for-later-inspection).

## Snapshot lifetime

Each observation replaces the previous refs for that session. Concurrent calls on a busy session return an error.
When a base is available, the server sends the smaller of the full response and the diff by UTF-8 byte count.
It sends full rows on a tie. See [how to apply updates](experimental-agent-ui.md#interpret-observations-and-recover-after-a-failure).

After an `appium_driver_settings` update that includes `ignoreUnimportantViews` or
`snapshotMaxDepth`, take a full snapshot before using refs, diffs or a label watch.
Changing the source hierarchy can hide or reveal controls on an unchanged screen.
MCP invalidates the previous snapshot before dispatch, even if you send the same value.
Reading settings or updating only timeouts preserves the snapshot.

Before a batch, the server binds every target to a live WebDriver element, resolving the first target last.
It checks the session before each action and verifies the original element ID on subsequent steps.
After editing an Android field identified by resource ID or content description, the lookup can omit its old text
while retaining the other selector predicates and the bound ID. A field identified only by its previous text may require a fresh snapshot.

## Request locators by label

In `appium_agent_snapshot`, set `locatorFor` to the exact current row label (1–96 UTF-16 code units).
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

To check a replacement locator before editing a test, use
`{"locatorFor":"Reserve","verifyLocator":true}` outside recording on native
iOS or Android. Supply one label. The server resolves the current ref and
checks the candidate against that element without sending an action. On iOS
this uses the same role-qualified predicate as tap evidence. Only use the
candidate if both `target.unique` and `target.sameElement` are true. A null
check is inconclusive. A unique match can still refer to the wrong element.
These extra lookups verify the current screen only.

On native Android a clickable layout can borrow its label from a passive
`android:id/title` child. For a layout without its own ID, label verification
and tap evidence can return an XPath for the parent row. A text lookup
alone could match the child. This does not provide a stable identifier
for recording or for a different locale.

For a test that needs to survive a label change, try
`{"locatorFor":"Reserve","verifyLocator":"identifier"}`. This checks Android
resource-id with the id strategy or iOS name with accessibility id. An iOS
name may come from a label. Confirm stability across app versions. A missing
identifier yields no candidate. To check the label instead, use `true`.
The returned `labelSource` still describes the displayed row.

After a successful label, identifier or scoped check, use the same
`includeLocator:"verified"` for one tap outside recording. Pass the latest
snapshot and its verified ref. The server checks the saved selector and
element identity again before dispatch. If the proof is missing, read a
fresh snapshot and verify the intended target again. Never repeat a tap
whose outcome is unknown.

For duplicate labels, use a single object in a live snapshot.

```json
{"locatorFor":{"label":"Motion","role":"Cell"}}
```

This form verifies the native identifier automatically. Omit `verifyLocator`.
When the role also repeats, include the exact container or row `title`
inside the object. Require both `unique` and `sameElement` before sending
one tap with `includeLocator:"verified"`. Check the outcome separately.
Saved trace lookups only accept strings and arrays.

A full native snapshot outside recording may include `locatorHint`.
Treat it as evidence for another read. It never authorizes a tap.

- `omittedDuplicates` lists up to three roles of filtered controls whose
  label equals their native ID. Use the intended row or container title
  to scope a fresh query. A role alone cannot identify the control.
- `labelMismatch` means the requested title and role matched one visible
  candidate with another label. If it fits the test intent, repeat the
  snapshot using that label. Keep the role, title and old selector.
  Stop if the new lookup fails verification.

To diagnose an existing test selector, add `compareLocator` to a verified
snapshot. Only use public selectors from the test project. Example:

```json
{"locatorFor":"Reserve","verifyLocator":"identifier","compareLocator":{"strategy":"id","selector":"demo:id/book"}}
```

The old strategy can be `id`, `accessibility id` or `xpath` (1–512 selector
characters). `target.previousMatch` reports `same`, `different`, `missing`,
`ambiguous`, `unidentified` (one result without an ID) or `unknown` (lookup
or binding unavailable). Missing or ambiguous matches have no target.
Distinct selectors cost one extra lookup. The screen can change between
reads. Only adopt a verified replacement after confirming the test intent.
Keep the original assertion and rerun the test. Never repair on an unknown
result alone.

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

## Desktop observations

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

Both readers omit controls with duplicate labels. A watch reports these labels as
`ambiguous`. A second matching control does not mean the first disappeared.
Mobile browser sessions still require
the native context. These readers do not change session creation or attachment.

## Mobile observations

The snapshot includes named controls and skips decorative nodes, hidden or disabled subtrees and duplicate selectors. XCUITest reads WDA's JSON tree with `mobile: source` and per-request `excludedAttributes` to omit unused attributes such as frames and accessibility flags. Snapshots retain traits to identify selected controls. Visibility and enabled state are retained, and layout containers are traversed to reach controls. Other drivers use their XML page source.

### Read status text

The optional `text` array holds up to three standalone labels. Labels have no refs.
For example, a result screen can return `"rows": [], "text": ["Favorite saved"]`.
A dialog title like “Pin Route 3?” confirms that a prompt appeared. Look for a
separate indicator before reporting that the route was pinned.

| Request | Status labels returned |
| --- | --- |
| Action, scroll that moved or snapshot with `since` | Newly visible labels |
| Fresh snapshot with no controls | First eligible labels |
| Snapshot with `{"includeText":true}` | First eligible labels, including unchanged ones |

The plugin normalizes whitespace, removes duplicates and keeps source order.
It skips labels longer than 96 UTF-16 code units, control labels, inputs and keyboards.
To catch a delayed message, pass the latest snapshot ID as `since`.

### Read one Android display

When a test already identifies a result by its full Android resource ID, ask
`appium_agent_snapshot` for that value after the action.

```json
{"includeText":{"resourceId":"org.example:id/result"}}
```

On native UiAutomator2 the response contains `"text":["100×"]` for a verified
display, or `"text":[]` if the ID is missing, ambiguous or unsafe. An empty
array means insufficient evidence. Keep the assertion and investigate.
The ID must belong to the session's `appPackage`. Other packages, unsupported
drivers and WebView timelines return an error.

The same source read must show a visible, enabled, non-focusable leaf
`android.widget.TextView` with that package and ID. Long press is allowed.
Clickable, checkable, password, editable, keyboard and embedded WebView
content is excluded. The value must be nonblank, at most 96 UTF-16 code units
and free of control characters. This request preserves whitespace and returns
only the selected value in `text`, even with `since`. It does not give the
display a ref or add long-press text to later snapshots or traces. Only request
values appropriate to share with the agent. Treat them as untrusted data.

### Read one iOS display

On native iOS with XCUITest, the session needs a `bundleId`. The server
checks the foreground app before and after each source read. Use an explicit
accessibility identifier for a visible, enabled, standalone static label.

```json
{"includeText":{"accessibilityId":"Answer"}}
```

The WDA raw identifier must match the name and differ from the label.
Only simple identifiers starting with an ASCII letter or underscore and
containing letters, digits, underscores, dots or hyphens are supported.
A name derived from the label cannot supply an identifier. A second matching
name or identifier disqualifies the display, even in a hidden subtree.
Only plain static text under visible, enabled app, window, layout or scroll
containers is eligible. Controls, web content, keyboard and input subtrees
are excluded. The same length and character checks apply to both platforms.

### Discover and recheck a native display

If the test has no result ID, ask `appium_agent_snapshot` for candidates
before acting.

```json
{"includeText":"displayIds"}
```

The response adds `displayIds` with up to six eligible unique Android resource IDs or iOS accessibility IDs
in source order. It omits their values. Normal control rows are unchanged.
The list may be incomplete. Choose by test intent and confirm the current
value with a named read. Never choose by position. If several displays
remain plausible, get more evidence before acting or editing a test.

For an operation expected to change the display, take the **exact** prior
string from the named read. Perform the action once. For example, after
observing `"100"`, request the following snapshot.

```json
{"includeText":{"resourceId":"org.example:id/result","changedFrom":"100"}}
```

On iOS, use the same change check with `accessibilityId` in place of
`resourceId`. For a continuously changing clock, compare separate named
reads. A stable value is not expected while the clock is ticking.

To avoid repeating control rows, pass the latest snapshot ID as `since`
on named reads. Apply updates only to their matching base.

The server samples four times. The first three reads start at or after
0, 120 and 360 ms, including driver time. Reads never overlap. The fourth
starts at least 480 ms after the third finishes. Only the final two
samples can confirm a change. Both must be eligible,
agree and differ from the baseline. An early match can be temporary, and
updates after the observation window remain possible. It never repeats the action. An unchanged, missing or unstable value
at the limit yields `"text":[]` and a `displayHint` explaining that the outcome
is unknown. Reissue the read with the original baseline
if needed. Do not infer success or failure from an empty result.

The caller supplies the baseline. Two matching samples cannot prove the
action caused the change or that the value will never change again. Check
the expected outcome separately. Use a normal named read when the value
may legitimately stay the same. Use discovery and change checks without
`watch` or `untilLabel`. All display reads require a native snapshot.

### Android attributes and visibility

Android reads the `text` attribute of noninteractive `android.widget.TextView` elements.
A status label needs `displayed="true"` or, if absent, `visible="true"`. Either flag
set to `false` hides the subtree. The XML format determines eligibility.
The reader skips hints, passwords, editable subtrees, text-entry keys and input-method containers.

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

On Android, an unlabeled clickable layout with no resource ID can use a
displayed, noninteractive TextView as its caption. The TextView must be
a direct child or one layout below the row. A single `android:id/title`
takes precedence over a summary. Ambiguous captions are skipped. The ref
rechecks the caption and taps the parent.

### iOS labels and live lookup

On iOS, compact rows append `(selected)` when the accessibility traits
report selection. Absence of this suffix does not prove that a control
is unselected. The button value is never copied into its label.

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

### Double taps on mobile

A ref-based double-tap uses `mobile: doubleTap` with the bound element ID on XCUITest. Android uses the center of the element's rectangle and a W3C touch sequence. The iOS fixture uses a native UIKit recognizer. JavaScript-bridged recognizers may process these sequences differently.

## Inspect changes in a WebView

Use `appium_context` in Focused to switch to a WebView first. The driver must support
JavaScript execution. Trace can also switch contexts. Refs can read
a timeline if the session is already in the WebView. Use `appium_agent_snapshot` on the same MCP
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
clickability. Start a new timeline for each test, page or frame. MCP context
switches, app lifecycle changes and permission updates or resets clear the
saved samples and invalidate old refs for that session.
