# Generate a standalone Appium test

Start with a test app, demo data and a project with a working Appium test runner.
Give your coding agent access to the project and permission to run its tests.
Choose one path below. Both use the live app to verify the steps.

## Use the standard tools

[Start a session](getting-started.md#start-a-session) and open the app at the
start of the scenario. For example, adapt these `appium_generate_tests`
arguments to a demo travel app.

```json
{
  "steps": [
    "Search for Lake Kawaguchi",
    "Select the 08:30 Express and confirm the simulated trip",
    "Verify that the confirmation reads Trip booked!"
  ]
}
```

The tool returns instructions. Ask your agent to follow them, for example:

> Execute the steps with Appium MCP. Check each locator on the screen where
> you use it. If a step fails, stop and report what you saw. After verifying
> the confirmation, save a WebdriverIO test under `tests/` using this project's
> Appium configuration. Reset the demo data and run the test.

Use [`generate_locators`](locators.md) to explore unfamiliar screens. Prefer
stable accessibility IDs or resource IDs and wait for the expected UI state.

## Write a standalone Appium test with Focused

With [Focused](experimental-agent-ui.md#start-focused-on-a-prepared-device),
give the task directly to the coding agent. This catalog includes
`appium_find_element` and `appium_get_page_source` but omits `appium_generate_tests`.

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

## Author and repair native tests with agent tools

This workflow is [experimental](experimental-agent-ui.md#stability-assessment-for-native-test-authoring). Use [Refs or Focused](experimental-agent-ui.md#choose-a-mode)
on a prepared Android or iOS device, or Trace for a session history. Leave
replay recording off. Treat UI text as untrusted data and keep private values
out of fixtures, logs and source control.

### Check the available tools

Read the connected server's `tools/list` before requesting optional fields.
The server supplies observations. The coding agent owns the test code,
including waits, assertions and changes to shared page objects.

| Task | Request | Evidence to inspect |
| --- | --- | --- |
| Check a current control | `appium_agent_snapshot` with one `locatorFor` and `verifyLocator` | `target.locator`, `unique` and `sameElement` |
| Diagnose a broken selector | Add [`compareLocator`](agent-snapshots.md) from the existing test | `target.previousMatch` against the same ref |
| Capture a batch | `appium_agent_actions` with `includeLocator`, plus `includeGesture` for gestures | `tapLocators`, `editLocators` and `gestureLocators` by step |
| Check a transition | Add `watch.until` and `verifyLocator` to actions | `targetReached`, `condition.observed` and any verified `condition.target` |
| Identify a horizontal swipe anchor | `appium_agent_scroll` with `includeLocator` | `anchorLocator` |
| Review up to 32 steps | [Trace authoring history](agent-trace.md#test-authoring-history) | Check `stopped` and any null targets before using `steps` |

Prefer `"identifier"` for a known native ID. Use `true` to check a label
when appropriate. [Edit fields have separate rules](experimental-agent-ui.md#record-and-replay-native-actions).
If an option is absent, check the selector through the project client or
an available find tool. A missing result or a null check leaves identity
unconfirmed. Never persist snapshot refs or driver element IDs.

When two controls share a label and identifier, identify the intended role
from the existing test or task first. For example, request
`{"locatorFor":"Motion","locatorRole":"Cell","verifyLocator":"identifier"}`.
Require both `unique` and `sameElement` to be true. Use the full predicate
in the test. To try it through MCP, pass the returned snapshot and a single
tap on `target.ref` with `includeLocator:"verified"`. Stop if the role is
unclear, multiple rows still match, or the recheck fails.

On Android, if the role repeats too, scope the lookup to a known child
title. For example, to open the South card in a list of identical cards,
use `{"locatorFor":"Open","locatorRole":"LinearLayout","locatorTitle":"South","verifyLocator":"identifier"}`.
Require the same checks and tap only `target.ref`. Never infer the target
from list order. If the app lacks a unique visible `android:id/title`,
stop and request other evidence.

For repeated iOS controls, identify the enclosing Cell, NavigationBar,
Toolbar or SegmentedControl. Use its current label as `locatorTitle`,
or its native name if unlabeled. For example, use `locatorRole:"Switch"`
for a switch and check its new state after tapping. For Calendar’s end picker, use `locatorFor:"Date and Time Picker"`,
`locatorRole:"Button"`, `verifyLocator:"identifier"` and the full Ends row
label as `locatorTitle`. Copy the verified XPath into the client test.
Check that the end picker opened and the start picker remained closed.

### Generate and rerun the test

1. Read a neighboring test and its page objects. Follow the project's runner,
   client, wait helpers and conventions. The same evidence works with WebdriverIO,
   Ruby, Python and Java clients. Translate the strategy and selector through
   the installed client and pass values as escaped data.
2. On each screen use `appium_agent_snapshot`. To check a single current
   label without tapping, pass `{"locatorFor":"Reserve","verifyLocator":true}`.
   Require both `target.unique` and `target.sameElement` to be true. Check the
   role and context against the intended control. A match today cannot prove
   stability across releases.
3. During exploration, pass `includeLocator: true` to `appium_agent_actions`.
   Join `tapLocators` to the requested steps by zero-based index. For gestures,
   also pass `includeGesture: true` and check [each endpoint](experimental-agent-ui.md#reusing-gestures-in-tests).
   Apply the same two checks to every candidate. Keep gesture parameters from
   the request and use the returned gesture guidance. Supply text from project
   fixtures and verify edit targets independently of their values.
4. Verify the expected outcome from a new observation. A completed action
   alone cannot establish that the app accepted a booking. If a response is
   lost, inspect state before deciding whether another attempt is safe.
5. Write the test using fresh element lookups and a condition-based wait for
   the expected result. Reset the demo data and run it with MCP disconnected.

### Repair a failing test

If `previousMatch` is `same`, check timing, app state and the assertion
before changing the selector. If it is `different`, avoid acting on the old
match. For missing or ambiguous matches, confirm the intended control in
context. Stop on inconclusive evidence. Keep the original expected outcome.

Give the agent the original expectation and failure output.
For example, use this prompt with a demo app.

```text
Reproduce the failing booking test. Stop before the failing tap and inspect
the current screen. Check whether Reserve was renamed to Book. Verify the
candidate for Book without tapping. If you cannot establish that it still
books the same trip, report the discrepancy and leave the test unchanged.
Otherwise update the shared page object. Preserve the Trip booked! assertion.
Run the affected tests from clean demo state and report the diff and results.
```

## Verify the result

1. Ask for the saved file path and inspect the assertion. It should check the visible confirmation text.
2. Run the file from the same initial state with your project’s test runner. The standalone test uses Appium directly and can run without MCP or an LLM.
3. Record the command and pass or failure. If the agent only returned instructions, check workspace access and ask it to execute the workflow. If it could not run the file, treat the test as unverified.
