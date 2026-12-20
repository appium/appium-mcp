# Appium MCP documentation

Appium MCP lets an assistant control Android and iOS apps through the Model Context Protocol.
Start with the [installation guide](getting-started.md), then use the [tool reference](tools.md)
to explore the operations available in a session.

## Connect and operate a device

1. Check the [local or remote prerequisites](getting-started.md#prerequisites) and [configure your client](getting-started.md#installation).
2. [Create or attach to a session](getting-started.md#start-a-session). For shared servers, review [disconnect cleanup](sessions.md#client-disconnect) and the [remote server trust model](security.md#remote-server-security-and-trust-model).
3. Use the [tool catalog](tools.md) and [interaction examples](examples.md). To inspect a large UI tree, see [page source filtering](examples.md#page-source-file-output-and-filtered-summaries).

## Configure and operate the server

| Topic | Guide |
| --- | --- |
| Android, iOS, client setup and Appium 4 migration | [Device and client setup](setup.md) |
| Environment variables, tracing and logging | [Configuration](configuration.md) |
| Capabilities, ownership and cleanup | [Sessions](sessions.md) |
| HTTP transport and remote destinations | [Security](security.md) |
| Screenshots, recordings, vision, MCP Apps and headless operation | [Client features](features.md) |
| Find a plugin or list your own | [Plugin directory](plugin-directory.md) |
| Plugin loading and custom server composition | [Plugins](plugins.md) |

## Run an autonomous agent

| Situation | Start with |
| --- | --- |
| The device is ready and the agent manages the session | [Focused (recommended)](experimental-agent-ui.md#focused-catalog) |
| The agent needs device discovery and setup | [Compact](experimental-agent-ui.md#choose-a-mode) |
| You want to compare time, tokens and success rates | [Performance comparison](experimental-agent-ui.md#performance-comparison) |
| Your application controls the MCP server | [Fixed refs or automatic fallback](experimental-agent-ui.md#switch-the-server-catalog-at-runtime) |
| Your application chooses tools for each model turn | [Client-side selection](experimental-agent-ui.md#switch-tools-between-model-turns) |
| An action failed or a reference expired | [Interpreting observations and recovery](experimental-agent-ui.md#interpret-observations-and-recover-after-a-failure) |

For vision-assisted lookup, see [configuration](features.md#ai-vision-element-finding) and the
walkthrough in [English](AI_VISION_E2E_GUIDE_EN.md) or [中文](AI_VISION_E2E_GUIDE_CN.md).
The [original design](AI_ELEMENT_FINDING_DESIGN.md) and [中文设计稿](AI_ELEMENT_FINDING_DESIGN_CN.md)
describe an earlier proposal. Use the opt-in `appium_ai` tool for vision requests.

## Evaluate behavior

- [Published agent results](experimental-agent-results.md) explain the measured tradeoffs and the versions used.
- [Evaluation setup](https://github.com/appium/appium-mcp/blob/main/evals/README.md) covers credential-free checks, model runs and Codex with ChatGPT login.
- [Travel preferences](https://github.com/appium/appium-mcp/blob/main/evals/README.md#five-provider-travel-preferences-evaluation) uses native fixture apps and independent state checks.
- [Real-app workflows](https://github.com/appium/appium-mcp/blob/main/evals/mobile-workflows/REAL_APPS.md) cover application setup and isolated timing experiments.

## Extend the server

Use the [plugin API](plugins.md) to extend an installation.
For repository changes, start with [contributor setup](CONTRIBUTING.md#development-setup),
the [component model](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/architecture/model.c4) and the [tool implementation map](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/README.md).
