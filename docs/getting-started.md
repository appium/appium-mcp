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

For example, after selecting a local Android device, send these arguments to `appium_session_management`.

```json
{"action": "create", "platform": "android"}
```

Use `appium_get_window_size` to check the active session. When finished, use `action=delete` for
a session you created. Pass the intended `sessionId` when managing multiple devices.
Review [disconnect behavior](sessions.md#client-disconnect) before sharing a server.

Try a [first task](examples.md#first-task) or [choose an agent catalog](plugins.md#experimental-native-ui-interactions).
