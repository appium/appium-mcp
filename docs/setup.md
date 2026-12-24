# Set up your MCP client

<a id="device-and-client-setup"></a>

## Set up with Appium Skills

If your agent has access to [Appium Skills](https://github.com/appium/skills),
ask it to use [`setup-appium-mcp`](https://github.com/appium/skills/blob/main/skills/setup/integrations/setup-appium-mcp/SKILL.md).
For example:

> Use `setup-appium-mcp` to configure this project in Codex on macOS for a local Android
> emulator. Check for an existing registration first, then verify that Codex
> can list the Appium MCP tools.

Adapt the client, OS and target to your environment. For help choosing a driver
or preparing its prerequisites, start with the [`setup` skill](https://github.com/appium/skills/blob/main/skills/setup/SKILL.md).

## Manual setup

Check [Node.js and npm](getting-started.md#prerequisites), then choose one client.
For clients that read `mcpServers`, use the [stdio configuration](getting-started.md#installation).

## Codex CLI

For **local Android**, [set both paths](android.md) first. In a POSIX shell,
pass them explicitly when registering the server:

```sh
codex mcp add appium-mcp \
  --env "ANDROID_HOME=$ANDROID_HOME" \
  --env "JAVA_HOME=$JAVA_HOME" \
  -- npx -y appium-mcp@latest
```

For **iOS or remote Appium**, use this command instead:

```sh
codex mcp add appium-mcp -- npx -y appium-mcp@latest
```

Run `codex mcp list` to check the registration. If you move the SDK or JDK,
update the saved paths and restart the server.

## Cursor

[![Install MCP Server](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en-US/install-mcp?name=appium-mcp&config=eyJkaXNhYmxlZCI6ZmFsc2UsInRpbWVvdXQiOjEwMCwidHlwZSI6InN0ZGlvIiwiZW52Ijp7IkFORFJPSURfSE9NRSI6Ii9Vc2Vycy94eXovTGlicmFyeS9BbmRyb2lkL3NkayJ9LCJjb21tYW5kIjoibnB4IGFwcGl1bS1tY3BAbGF0ZXN0In0%3D)

For local Android, replace the example `ANDROID_HOME` and add `JAVA_HOME`
in the server’s `env` object. For other targets, remove the example SDK path.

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

[Prepare an emulator or USB device](android.md). If your client filters shell
variables, set `ANDROID_HOME` and `JAVA_HOME` to absolute paths in the server
environment and make sure `PATH` includes the SDK’s `platform-tools` directory.

## iOS (macOS only)

[Boot a simulator](ios-simulator.md) or [sign WDA for a physical device](ios-device.md).

## Remote Appium

[Create or attach to a session](remote.md) on an existing server.

## Upgrading embedded sessions to Appium 4

Review the [capability and driver changes](migration.md).
