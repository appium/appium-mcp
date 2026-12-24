# Set up your MCP client

<a id="device-and-client-setup"></a>

Check [Node.js and npm](getting-started.md#prerequisites), then choose one client.
For clients that read `mcpServers`, use the [stdio configuration](getting-started.md#installation).

## Codex CLI

```sh
codex mcp add appium-mcp -- npx -y appium-mcp@latest
codex mcp list
```

## Cursor

[![Install MCP Server](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en-US/install-mcp?name=appium-mcp&config=eyJkaXNhYmxlZCI6ZmFsc2UsInRpbWVvdXQiOjEwMCwidHlwZSI6InN0ZGlvIiwiZW52Ijp7IkFORFJPSURfSE9NRSI6Ii9Vc2Vycy94eXovTGlicmFyeS9BbmRyb2lkL3NkayJ9LCJjb21tYW5kIjoibnB4IGFwcGl1bS1tY3BAbGF0ZXN0In0%3D)

For local Android, replace the example `ANDROID_HOME` with your SDK path.
For other targets, remove it.

## Gemini CLI

```bash
gemini mcp add appium-mcp npx -y appium-mcp@latest
```

## Claude Code CLI

```bash
claude mcp add appium-mcp -- npx -y appium-mcp@latest
```

## Verify registration

Reload the client and ask it to list Appium MCP tools. With the default catalog,
`appium_session_management` should appear. If it does not, [check the client environment](troubleshooting.md#no-appium-tools-appear).

## Android

[Prepare an emulator or USB device](android.md). Make sure the client inherits `ANDROID_HOME` and `PATH`.

## iOS (macOS only)

[Boot a simulator](ios-simulator.md) or [sign WDA for a physical device](ios-device.md).

## Remote Appium

[Create or attach to a session](remote.md) on an existing server.

## Upgrading embedded sessions to Appium 4

Review the [capability and driver changes](migration.md).
