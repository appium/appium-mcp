# Getting started

For guided setup, [use Appium Skills](setup.md#set-up-with-appium-skills) to register the server and verify tool discovery. For manual setup, follow the steps below.

## Prerequisites

Use Node.js 22.23.4 or later on the 22.x line, 24.22.1 or later on the 24.x line,
or 26.12.1 or newer. Use npm 10 or newer.

| Session | What to install on the MCP host |
| --- | --- |
| Local Android | JDK, Android SDK and platform tools. The package includes UiAutomator2. |
| Local iOS | macOS and Xcode with the target simulator runtime or a connected device. The package includes XCUITest. |
| Remote Appium | Node.js and npm. The remote server supplies the drivers and platform tools. |

For local sessions, the MCP server starts drivers directly. You can skip installing a global Appium
server and running `appium driver install`. For remote sessions, provide `remoteServerUrl` to
`appium_session_management` when creating or attaching to a session.

Choose [Codex, Cursor, Gemini CLI or Claude Code](setup.md), or use the JSON below.

## Installation

For a client that uses an `mcpServers` configuration, add this server entry and reload the client.

```json
{
  "mcpServers": {
    "appium-mcp": {
      "command": "npx",
      "args": ["-y", "appium-mcp@latest"]
    }
  }
}
```

For [local Android](android.md), include `ANDROID_HOME` and `JAVA_HOME` in the
server entry’s `env` object if the client does not inherit them.
Set `CAPABILITIES_CONFIG` only when using
a [capabilities file](sessions.md#capabilities).

### Start a session

Ask the client to list the server's tools. In the default catalog, call
`appium_session_management` with `{"action":"list"}` to check connectivity without starting a driver.

| Target | First step |
| --- | --- |
| [Android](android.md) | Check `adb devices` and select a device. |
| [iOS simulator](ios-simulator.md) | Boot the simulator and prepare WebDriverAgent. |
| [Physical iOS device](ios-device.md) | Pair the device and sign WebDriverAgent. |
| [Remote Appium](remote.md) | Create a session or attach with a session ID. |

### Verify the connection

On a running Android emulator, try this prompt with the default catalog:

> Use Appium MCP to select my Android emulator. If several devices are available,
> ask me which to use. Create a local Android session, report the window width
> and height, then delete only the session you created.

The assistant can use `select_device`, then call `appium_session_management` with
`{"action":"create","platform":"android"}`. On any platform, `appium_get_window_size`
should return a positive width and height, for example `Width: 1080, Height: 2400`.
No test app is required.

For a session you created, finish with `action=delete`. For an attached session,
use `action=detach` to leave it running. Pass `sessionId` on every call when working
with multiple sessions. Review [disconnect behavior](sessions.md#client-disconnect)
before sharing a server.

Next, [try an app task](examples.md#first-task) or [choose an agent mode](experimental-agent-ui.md#choose-a-mode).

## Troubleshooting

[Find your symptom](troubleshooting.md) if tools, devices or sessions are missing.
