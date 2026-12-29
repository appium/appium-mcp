# Appium MCP

[![npm version](https://img.shields.io/npm/v/appium-mcp.svg)](https://npmjs.org/package/appium-mcp)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

Appium MCP connects an MCP client to Android and iOS devices. An assistant can inspect the screen,
interact with an app, capture screenshots and generate tests. Run the bundled drivers locally or
connect to an existing Appium server.

## Installation

[Set up with Appium Skills](docs/setup.md#set-up-with-appium-skills) or configure your client manually.

Use a [supported Node.js version](docs/getting-started.md#prerequisites) and npm 10 or newer.
For MCP clients that use `mcpServers`, add this stdio configuration.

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

## Try it

[Prepare your device and client](docs/setup.md), then ask your assistant:

> Use Appium MCP to start a local session on my running Android emulator.
> Report the window width and height, then delete only the session you created.

Expect two positive numbers. The package includes the Android and iOS drivers.
See [your first session](docs/getting-started.md#start-a-session) for iOS or a remote Appium server.

[Try an app task](docs/examples.md) or [explore the available tools](docs/tools.md).

## Agent mode

On a prepared device, [standalone Refs](docs/experimental-agent-ui.md#start-standalone-refs)
gives an agent five tools to manage the session, read the screen, act on controls, scroll and follow known Android paths.
Run this from a project with `appium-mcp` installed.

```sh
npx appium-mcp --plugin appium-mcp/experimental/agent-refs
```

Choose [Focused](docs/experimental-agent-ui.md#start-focused-on-a-prepared-device)
to switch apps, inspect elements or [write a standalone test](docs/generate-tests.md).
For automatic fallback from Refs to Focused, use [Auto](docs/experimental-agent-ui.md#start-auto)
with a client that refreshes its tool list. [Host applications](docs/agent-host.md#runtime-modes)
can also switch modes at runtime.

```sh
npx appium-mcp --plugin appium-mcp/experimental/agent-auto
```

## Plugins

[Browse plugins](docs/plugin-directory.md) or [build your own](docs/plugins.md).
Load only trusted plugins. They run in the server process.

[Documentation](https://appium.github.io/appium-mcp/) · [Markdown guides](docs/README.md) · [Benchmarks](docs/experimental-agent-results.md) · [Contributing](docs/CONTRIBUTING.md) · [Workspaces](https://github.com/appium/appium-mcp/blob/main/WORKSPACES.md) · [License](LICENSE)
