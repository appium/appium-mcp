# Appium MCP documentation

## Connect and operate a device

1. Check the [local or remote prerequisites](../README.md#-prerequisites) and [configure your client](../README.md#installation).
2. [Create or attach to a session](../README.md#start-a-session). For shared servers, review [disconnect cleanup](../README.md#client-disconnect) and the [remote server trust model](../README.md#remote-server-security-and-trust-model).
3. Use the [tool catalog](../README.md#-available-tools) and [interaction examples](../README.md#-usage-examples). To inspect a large UI tree, see [page source filtering](../README.md#page-source-file-output-and-filtered-summaries).

## Run an autonomous agent

| Situation | Start with |
| --- | --- |
| The client needs device discovery and setup | [Standard tools](../README.md#platform--device-setup) |
| The client loads one catalog at startup | [Compact or focused](experimental-agent-ui.md#choose-a-mode) |
| Your application controls the MCP server | [Fixed refs or automatic fallback](experimental-agent-ui.md#switch-the-server-catalog-at-runtime) |
| Your application chooses tools for each model turn | [Client-side selection](experimental-agent-ui.md#switch-tools-between-model-turns) |
| An action failed or a reference expired | [Interpreting observations and recovery](experimental-agent-ui.md#interpret-observations-and-recover-after-a-failure) |

For vision-assisted lookup, see [configuration](../README.md#ai-vision-element-finding) and the
walkthrough in [English](AI_VISION_E2E_GUIDE_EN.md) or [中文](AI_VISION_E2E_GUIDE_CN.md).
The [original design](AI_ELEMENT_FINDING_DESIGN.md) and [中文设计稿](AI_ELEMENT_FINDING_DESIGN_CN.md)
describe an earlier proposal. Use the opt-in `appium_ai` tool for vision requests.

## Evaluate behavior

- [Published agent results](experimental-agent-results.md) explain the measured tradeoffs and the versions used.
- [Evaluation setup](../evals/README.md) covers credential-free checks, model runs and Codex with ChatGPT login.
- [Travel preferences](../evals/README.md#five-provider-travel-preferences-evaluation) uses native fixture apps and independent state checks.
- [Real-app workflows](../evals/mobile-workflows/REAL_APPS.md) cover application setup and isolated timing experiments.

## Extend the server

Use the [plugin API](../README.md#-plugin-api) to extend an installation.
For repository changes, start with [contributor setup](CONTRIBUTING.md#development-setup),
the [component model](../architecture/model.c4) and the [tool implementation map](../src/tools/README.md).
