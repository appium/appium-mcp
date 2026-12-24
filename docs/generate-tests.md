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

## Verify the result

1. Ask for the saved file path and inspect the assertion. It should check the visible confirmation text.
2. Run the file from the same initial state with your project’s test runner. The standalone test uses Appium directly and can run without MCP or an LLM.
3. Record the command and pass or failure. If the agent only returned instructions, check workspace access and ask it to execute the workflow. If it could not run the file, treat the test as unverified.
