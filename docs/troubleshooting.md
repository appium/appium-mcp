# Troubleshooting

## No Appium tools appear

Check `node --version` and `npm --version` in the environment that launches the
[client](setup.md). Compare them with the [prerequisites](getting-started.md#prerequisites).
Reload the client and request `tools/list`. With the default catalog, try
`appium_session_management` with `{"action":"list"}`. An empty session list is a successful connection.

## A tool is missing

- **Device discovery:** `select_device` is available in Standard, Trace and the [host’s `off` mode](agent-host.md#runtime-modes). For [remote sessions](remote.md), skip discovery.
- **Session management:** Refs, Auto and Focused include `appium_session_management`. If it is missing, check the [host policy and client selection](agent-host.md#runtime-modes).
- **Vision:** check [required variables](vision.md) and [provider errors](AI_VISION_E2E_GUIDE_EN.md#7-common-error-troubleshooting).
- **Plugin loading:** install the package in the [working directory used by the server](plugins.md#load-plugins-from-the-command-line).

## Android device missing

Run `adb devices` on the MCP host. If the command is missing, check the
[SDK paths](android.md) inherited by the client. If the device is unauthorized,
unlock it and approve USB debugging for your trusted computer. Retry once the status is `device`.

If `adb devices` works but the session fails to start, check `JAVA_HOME` and
`ANDROID_HOME` in the [server environment](setup.md#android). A successful
device listing only confirms that ADB can see the device.

## iOS preparation fails

- For a [simulator](ios-simulator.md), check the selected UDID, installed runtime, `boot` and `wda_download`. A skipped `wda_install` is expected. For installation or launch failures, inspect the XCUITest logs from session creation. Verify that the driver can read `appium:prebuiltWDAPath` and that no external `appium:webDriverAgentUrl` is set in the capabilities or `CAPABILITIES_CONFIG`.
- [Physical device](ios-device.md): check pairing, Developer Mode and the signing profile for the selected UDID.

Wait for `ready: true`. Serialize the entire `capabilitiesHint` object once before passing it as `capabilities`.

## A session disappeared

Run `appium_session_management` with `{"action":"list"}`. By default, disconnecting
a client cleans up all [MCP-owned sessions](sessions.md#client-disconnect) on that
server. If the original owner confirms an attached session is still live,
[attach again](remote.md#attach-to-an-existing-session).

## An element or ref stopped working

Check the session ID and current context. Agent tools require `NATIVE_APP`.
After a screen change, [take a fresh snapshot](experimental-agent-ui.md#interact-with-a-screen)
and check whether the previous action succeeded before repeating it.
For standard tools, [find the element again](examples.md#find-and-interact-with-elements)
using a stable identifier. If a test file is missing, [check the agent's output](generate-tests.md#verify-the-result).
