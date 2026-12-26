# Appium MCP documentation

Appium MCP lets an assistant control Android and iOS apps through the Model Context Protocol.

## Connect and operate a device

| I want to… | Start here |
| --- | --- |
| Connect a device | [Install and verify the connection](getting-started.md) |
| Use an existing Appium server | [Create or attach to a remote session](remote.md) |
| Interact with an app | [Try a task](examples.md#first-task) or [look up a tool](tools.md) |
| Run an autonomous task | [Choose an agent mode](experimental-agent-ui.md#choose-a-mode) · [Compare measurements](experimental-agent-results.md) |
| Find a reliable selector | [Generate and verify locators](locators.md) |
| Turn a workflow into a regression test | [Write a standalone test](generate-tests.md) |
| Fix a connection or session problem | [Troubleshoot setup](troubleshooting.md) |

## Configure and operate the server

| Topic | Guide |
| --- | --- |
| Device and client setup | [MCP clients](setup.md) · [Android](android.md) · [iOS simulator](ios-simulator.md) · [Physical iOS device](ios-device.md) |
| Upgrade embedded sessions | [Appium 4 migration](migration.md) |
| Environment variables, tracing and logging | [Configuration](configuration.md) · [Logging and tracing](tracing.md) |
| Capabilities, ownership and cleanup | [Sessions](sessions.md) |
| HTTP transport and remote destinations | [Security](security.md) |
| Screenshots, recordings, MCP Apps and headless operation | [Client features](features.md) |
| Find a plugin or list your own | [Plugin directory](plugin-directory.md) |
| Plugin loading and custom server composition | [Plugins](plugins.md) |

## Run an autonomous agent

- [Start standalone Refs](experimental-agent-ui.md#start-standalone-refs) for session management and ref-based UI actions.
- [Start Auto](experimental-agent-ui.md#start-auto) to expand from Refs to Focused when navigation stalls.
- [Use Focused](experimental-agent-ui.md#start-focused-on-a-prepared-device) to manage apps, change contexts or inspect elements.
- [Use a local or remote session](experimental-agent-ui.md#local-and-remote-sessions)
- [Choose tools per model turn](agent-host.md#switch-tools-between-model-turns) or [change the server catalog](agent-host.md#switch-the-server-catalog-at-runtime)
- [Read status text and look up locators](agent-snapshots.md)
- [Recover after an action fails](experimental-agent-ui.md#interpret-observations-and-recover-after-a-failure)

For vision-assisted lookup, see [vision setup](vision.md) and the
walkthrough in [English](AI_VISION_E2E_GUIDE_EN.md) or [中文](AI_VISION_E2E_GUIDE_CN.md).
The [original design](AI_ELEMENT_FINDING_DESIGN.md) and [中文设计稿](AI_ELEMENT_FINDING_DESIGN_CN.md)
describe an earlier proposal. Use the opt-in `appium_ai` tool for vision requests.

## Evaluate behavior

- [Diagnose a test run with Trace](agent-trace.md) using failure snapshots and recorded operation history.
- [Roam on iOS Simulator](experimental-agent-results.md#roam-on-ios-simulator) compares the same three taps in SwiftUI and WKWebView.
- [Roam extended flow](experimental-agent-results.md#roam-extended-flow) compares token counts for CLI and host Refs, CLI Focused and host Auto.
- [Published agent results](experimental-agent-results.md) explain the measured tradeoffs and the versions used.
- [Evaluation setup](https://github.com/appium/appium-mcp/blob/main/evals/README.md) covers credential-free checks, model runs and Codex with ChatGPT login.
- [Travel preferences](https://github.com/appium/appium-mcp/blob/main/evals/README.md#five-provider-travel-preferences-evaluation) uses native fixture apps and independent state checks.
- [Real-app workflows](https://github.com/appium/appium-mcp/blob/main/evals/mobile-workflows/REAL_APPS.md) cover application setup and isolated timing experiments.

## Extend the server

Use the [plugin API](plugins.md) to extend an installation.
For repository changes, start with [contributor setup](CONTRIBUTING.md#development-setup),
the [component model](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/architecture/model.c4) and the [tool implementation map](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/README.md).
