# Getting started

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

See [device and client setup](setup.md) for Android, iOS, Cursor, Gemini CLI and Claude Code.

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

If your client does not inherit your shell environment, pass platform settings such as
`ANDROID_HOME` in the server entry's `env` object. Set `CAPABILITIES_CONFIG` only when using
a [capabilities file](sessions.md#capabilities).

### Start a session

Ask the client to list the server's tools. In the default catalog, call
`appium_session_management` with `{"action":"list"}` to check connectivity without starting a driver.

| Target | First steps with the default catalog |
| --- | --- |
| Local Android | Use `select_device`, then create an `android` session. Omit `remoteServerUrl`. |
| Local iOS simulator | Use `select_device` and `prepare_ios_simulator`, then create an `ios` session. Pass the returned `capabilitiesHint` as a JSON string in `capabilities`. |
| Local iOS device | Use `select_device`, then [prepare signed WDA](tools.md#prepare-a-real-ios-device) with `appium_prepare_ios_real_device`. Create an `ios` session using the returned `capabilitiesHint` as a JSON string in `capabilities`. |
| New remote session | Skip local selection. Use `action=create` with `remoteServerUrl`, `platform` and the capabilities required by the server. |
| Existing remote session | Use `action=attach` with `remoteServerUrl` and `sessionId`. Use `action=detach` to stop managing it while leaving it running. |

#### Verify the connection

On a running Android emulator, try this prompt with the default catalog:

> Use Appium MCP to select my Android emulator. If several devices are available,
> ask me which to use. Create a local Android session, report the window width
> and height, then delete only the session you created.

The assistant can use `select_device`, then call `appium_session_management` with
`{"action":"create","platform":"android"}`. On any platform, `appium_get_window_size`
should return a positive width and height. No test app is required.

For a session you created, finish with `action=delete`. For an attached session,
use `action=detach` to leave it running. Pass `sessionId` on every call when working
with multiple sessions. Review [disconnect behavior](sessions.md#client-disconnect)
before sharing a server.

Next, [try an app task](examples.md#first-task) or [choose an agent mode](experimental-agent-ui.md#choose-a-mode).

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No Appium tools appear | Check the [Node.js version](#prerequisites) available to the client, reload its configuration and request `tools/list`. |
| `select_device` is missing | Use the default catalog or [Compact](experimental-agent-ui.md#plugin-reference) for local discovery. Remote sessions skip this step. |
| Android device missing | Run `adb devices` on the MCP host. Check [SDK paths](setup.md#android) in the client's environment. |
| iOS device preparation fails | Check pairing and [WebDriverAgent signing](tools.md#prepare-a-real-ios-device). Wait for `ready: true` before creating the session. |
| A session disappeared after reconnecting | By default, disconnecting a client cleans up all [MCP-owned sessions](sessions.md#client-disconnect) on that server. |
