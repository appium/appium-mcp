# Experimental CDP for Chrome

Run the plugin from a project with this build of Appium MCP installed.

```sh
npx appium-mcp --plugin appium-mcp/experimental/cdp
```

For a source checkout, build the appium-mcp workspace and run
`node packages/appium-mcp/dist/index.js --plugin appium-mcp/experimental/cdp`
from the repository root. Use a supported Node.js version with WebSocket support.
Use a private local client and a dedicated test browser. ChromeDriver and the
plugin must run on the same host. The plugin only accepts loopback debugging
addresses. It never creates its own ADB forward.

## Start or select a session

- **Desktop** — Set `APPIUM_MCP_CHROMEDRIVER` to a compatible ChromeDriver executable
  on the MCP host if needed. Call `appium_cdp_start_chromium` with `{}` to start
  a headless session. The session is registered with Appium MCP.
- **Android** — Prepare a device with Chrome installed. Use
  `appium_session_management` with the following arguments, adding your device
  and driver settings to the JSON string as needed.

```json
{
  "action": "create",
  "platform": "android",
  "capabilities": "{\"browserName\":\"Chrome\",\"appium:automationName\":\"UiAutomator2\",\"appium:chromeOptions\":{\"args\":[\"--no-first-run\"]}}"
}
```

An existing Chrome session must expose ChromeDriver's negotiated capabilities.
For UiAutomator2 stay in the web context and use a driver supporting
`mobile: getChromeCapabilities`. Select a session with `appium_session_management`
or pass its `sessionId` explicitly to both recording and export tools.

## Record operations

Call `appium_cdp` with the following arguments, replacing the URL and selectors
with your test page. The optional URL uses WebDriver navigation. The remaining
actions use a CDP WebSocket attached to the current Appium window.

```json
{
  "url": "http://127.0.0.1:8080/",
  "steps": [
    {"action": "buttons"},
    {"action": "text", "selector": "#run"},
    {"action": "click", "selector": "#run"},
    {"action": "text", "selector": "#run"}
  ]
}
```

On an Android emulator use a page reachable from the device, such as
`http://10.0.2.2:8080/` for a local test site. `buttons` reads button names from
the accessibility tree. `text` reads innerText. `click` scrolls the first CSS
match into view and sends mouse input at its center after checking visibility.
Use top-level documents. Frame traversal, shadow roots, new tabs, navigation
waits after clicks and mixed native action recording are unsupported.

## Mix Appium and CDP

The plugin records ordinary interactions from the start of a supported Chrome
session, including interactions before the first CDP call. Execute the tools
sequentially against the same session. For example, on a page with an input
and a button, run these calls in order. Replace each placeholder with the
element ID returned by the preceding search.

| MCP tool | Arguments |
|---|---|
| `appium_cdp` | `{"url":"http://127.0.0.1:8080/","steps":[{"action":"buttons"}]}` |
| `appium_find_element` | `{"strategy":"css selector","selector":"#field"}` |
| `appium_set_value` | `{"elementUUID":"INPUT_ID","text":"demo"}` |
| `appium_find_element` | `{"strategy":"css selector","selector":"#run"}` |
| `appium_gesture` | `{"action":"tap","elementUUID":"BUTTON_ID"}` |
| `appium_cdp` | `{"steps":[{"action":"text","selector":"#run"}]}` |
| `appium_get_text` | `{"elementUUID":"BUTTON_ID"}` |
| `appium_cdp_script` | `{"action":"generate"}` |

The script repeats the original element searches, including the index of
matches from `appium_find_elements`. Find elements again after clearing the
recording. If a reference cannot be reconstructed, generation stops with an
error. For Android, switch with `appium_context` to `NATIVE_APP` for native
controls and back to `CHROMIUM` before CDP. Each CDP batch obtains a fresh
debugging address and window handle.

The recording includes element lookups, active elements, text and attribute
reads, input, gestures, drag and drop, W3C actions, context changes, window
size, page source and screenshot requests, orientation, mobile keys, keyboard
and alert interactions, and app activation, termination, backgrounding and
deep links. Screenshot and page source requests replay the driver calls only.
Gestures replay resolved coordinates and depend on the same layout.
Session administration, installation, clipboard, device configuration and
other plugin tools are outside the recording.

Each successful CDP call records one batch of 1–30 steps. The limit is 100
CDP batches and 500 total recorded calls. Only successful calls are committed.
Failed calls may still have changed the page. Clear and repeat the scenario
if a partial action matters for replay. Avoid concurrent operations and tab changes.
URLs, locators and gesture parameters are part of the script. Keep secrets out
of those fields.

## Generate and run

Before deleting the session, call `appium_cdp_script` with
`{"action":"generate"}`. Save the text as `replay.mjs`. It contains the CDP
runtime and the ordered Appium and CDP operations for that session. It opens a
single fresh Appium session and closes it in a finally block. It prints observed
values as JSON. Add assertions or waits specific to your test. Login state,
page contents and original session credentials are excluded.

Install WebdriverIO and start a local Appium server on port 4723 with the
Chromium or UiAutomator2 driver installed. Run the script from the project.

```sh
npm install webdriverio@9
APPIUM_INPUT_1=demo node replay.mjs
```

Use `APPIUM_PORT` for a different local port, `ANDROID_SERIAL` for a specific
device, and `APPIUM_MCP_CHROMEDRIVER` for the matching driver executable.
Set `APPIUM_INPUT_1`, `APPIUM_INPUT_2` and so on in input order. Each
`appium_set_value` takes one plain string. A raw `appium_perform_actions`
call containing key events takes one JSON-encoded array of input sources.
Missing values stop the script before it creates a session. Set `START_URL`
if the scenario begins on a page that is already open. Use
`appium_cdp_script` with `{"action":"clear"}` to reset the recording.
Delete owned sessions or detach borrowed ones with `appium_session_management`.
