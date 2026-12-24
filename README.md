# Appium MCP

[![npm version](https://img.shields.io/npm/v/appium-mcp.svg)](https://npmjs.org/package/appium-mcp)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

Appium MCP connects an MCP client to Android and iOS devices. An assistant can inspect the screen,
interact with an app, capture screenshots and generate tests. Run the bundled drivers locally or
connect to an existing Appium server.

## Installation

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

[Start your first session](docs/getting-started.md) using the bundled Android or iOS drivers
or an existing Appium server. See [device and client setup](docs/setup.md) for platform requirements.

## Plugins

[Browse plugins](docs/plugin-directory.md) or [add your own](docs/plugin-directory.md#add-a-plugin).

Save the [example plugin](docs/plugins.md#load-plugins-from-the-command-line) as `checkout-plugin.mjs` in your project.
Only load trusted plugins. They run in the server process.

```sh
npm install appium-mcp
npx appium-mcp --plugin ./checkout-plugin.mjs
```

See the [plugin API](docs/plugins.md) for programmatic registration.

## Agent mode

If your host already manages the session and the agent can complete and verify
the task from screen observations, use [Refs](docs/experimental-agent-ui.md#refs-or-focused).
It exposes just three tools for taking snapshots, acting on controls and scrolling.

Choose **Focused** when the agent needs to launch the app, inspect the UI in
more detail or [write a standalone Appium test](docs/experimental-agent-ui.md#write-a-standalone-appium-test-with-focused).
On a prepared device, start Focused from a project with Appium MCP installed.

```sh
npx appium-mcp --plugin appium-mcp/experimental/agent-focused
```

Use `agent-compact` if the agent needs to discover or prepare devices.
[Compare success rates, time and token usage](docs/experimental-agent-ui.md#performance-comparison).

[Documentation](https://appium.github.io/appium-mcp/) · [Markdown guides](docs/README.md) · [Tool reference](docs/tools.md) · [Agent guide](docs/experimental-agent-ui.md) · [Benchmarks](docs/experimental-agent-results.md) · [Contributing](docs/CONTRIBUTING.md) · [Workspaces](https://github.com/appium/appium-mcp/blob/main/WORKSPACES.md) · [License](LICENSE)
