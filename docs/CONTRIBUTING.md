# Contributing to Appium MCP

Use this guide to add built-in tools and resources. To publish a link to an external plugin, [add it to the plugin directory](plugin-directory.md#add-a-plugin). See the [plugin API](plugins.md) for development guidance.

## Development setup

Use a [supported Node.js version](getting-started.md#prerequisites) and npm 10 or later. From the repository root, run

```sh
npm install
npm run build
npm test
```

Read the [component model](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/architecture/model.c4) before adding files. Each source file belongs
to one component. An arrow permits imports in its direction. Run `npm run check:architecture`
to check ownership, dependency boundaries, import cycles and public entry points of `@appium` packages.
When changing a boundary intentionally, update the model and explain the change in your PR.

| Change | Start here |
| --- | --- |
| Add a tool or change its schema | [Tool map](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/README.md) and [registration](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/index.ts) |
| Issue a driver command | [Driver adapter](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/drivers/adapter.ts) and [contract](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/drivers/types.ts) |
| Create, attach or resolve a session | [Session operations](https://github.com/appium/appium-mcp/tree/main/packages/appium-mcp/src/session) and [public facade](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/session-store.ts) |
| Change agent behavior | [Agent modes](experimental-agent-ui.md) and [evaluation guide](https://github.com/appium/appium-mcp/blob/main/evals/README.md) |

## Workspaces

Run npm commands from the repository root. Source paths below such as `src/tools` are
relative to `packages/appium-mcp`. The optional plugin lives in `packages/documentation`.
See the [workspace and release guide](https://github.com/appium/appium-mcp/blob/main/WORKSPACES.md)
for submodule setup, package checks and independent releases.

## Preview the documentation

Run these commands from the repository root after `npm install`. Use a Python virtual environment
to keep the documentation dependencies separate from other projects.

```sh
python3 -m venv .venv-docs
source .venv-docs/bin/activate
npm run install-docs-deps
npm run build:docs
npm run dev:docs
```

The build writes HTML to `site/`. Add new pages to `mkdocs.yml` and link them from the
[documentation index](README.md). Use relative Markdown links between pages under `docs/`.

The [documentation workflow](https://github.com/appium/appium-mcp/blob/main/.github/workflows/docs.yml)
runs `mkdocs build --strict` on pull requests to `main`. A successful build on a push to
`main` publishes the [documentation site](https://appium.github.io/appium-mcp/) through
GitHub Pages independently of npm releases.

## Table of Contents

- [Server logging](#server-logging)
- [MCP Tool Design Principles](#mcp-tool-design-principles)
- [Tool Response Contract](#tool-response-contract)
- [When to Create a New Tool vs. Consolidate](#when-to-create-a-new-tool-vs-consolidate)
- [Writing Actionable Error Messages](#writing-actionable-error-messages)
- [Adding New Tools](#adding-new-tools)
- [Adding New Resources](#adding-new-resources)
- [Code Style Guidelines](#code-style-guidelines)
- [Testing Your Tool](#testing-your-tool)
- [Formatting Best Practices](#formatting-best-practices)
- [Integrators (CI, farms, multi-session)](#integrators-ci-farms-multi-session)

---

## Integrators (CI, farms, multi-session)

Update the [sessions guide](sessions.md) when changing lifecycle or disconnect handling.
Document logging and telemetry changes in [configuration](configuration.md). Keep screenshots,
page source, prompts and credentials out of logs and examples.


---

## JSON tool responses

Use `stringifyToolJson(value)` from `src/utils/secret-masking.ts` for built-in
tool results and evidence. It filters string values before JSON escaping and
before plugin hooks receive the result. Pass `2` as the second argument for
indented output. Keep driver requests, persisted state and internal comparisons
separate from response formatting. See [tool text filtering](plugins.md#filtering-tool-text).

## Server logging

Use the shared [server logger](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/logger.ts) for diagnostics.
It keeps stdout available for stdio JSON-RPC and applies the server's
[tool text filter](plugins.md#filtering-tool-text) during tool execution.
For example, from a file in `packages/appium-mcp/src/tools/`:

```typescript
import {log} from '../logger.js';

log.info('Search completed', {matchCount, durationMs});
```

Pass objects and errors as separate arguments so filtering runs before formatting.
Pre-serializing with `JSON.stringify` can hide matches behind escape sequences.
Log only the fields needed for diagnosis. The text filter is optional, so omit
credentials, prompts, page source and screenshots even when filtering is enabled.

Call `sanitizeUrlForDisplay()` **before** interpolating a known URL into a
diagnostic. It uses the URL parser to remove userinfo, including passwords with
raw spaces. Omit sensitive paths, query parameters and fragments separately.

The fallback for log and error text masks through the last `@` in a URL
authority and recognizes common JSON separators. It also handles spaces in
`user:password` before the first `@`, such as `alice:123 pass word@hub.test`.
A path, query or fragment after the host helps identify credentials containing
both `@` and spaces. In ambiguous text, numeric prefixes can resemble ports
and a password suffix after an `@` can remain visible.
Percent-encode credentials and separate log fields with whitespace.

Run `npm run lint` from the repository root. Oxlint checks server source for
`console`, direct stdout or stderr access, `log.unwrap()` and direct logger imports.
Use named imports for other helpers such as `fs` from `@appium/support` or
`env` from `node:process`. Keep stream setup in `src/logger.ts`.
The WDIO helper imports its logger only to
configure log levels. The restrictions exclude `src/tests/`, including fixtures
that verify stdio behavior.

## MCP Tool Design Principles

Before writing or extending a tool, read this section. Tools in Appium MCP are consumed by an LLM via the Model Context Protocol. Tool quality is measured not by what the tool _does_ but by **how reliably the LLM can choose and invoke it**. Three principles flow from that:

1. **One user intent = one tool.** A tool should map to a single, coherent thing the caller wants to accomplish (e.g. "control the device screen", "manage an app's lifecycle", "query device state"). Tools that bundle unrelated intents confuse tool selection.
2. **Minimal, predictable parameter surface.** Every optional parameter is a potential source of LLM confusion. Prefer ~3–5 required fields and a tight set of optionals. If you need more than ~3 conditional fields (fields that are only valid under a specific `action`), that is a signal to split the tool.
3. **Errors must teach the LLM what to do next.** The LLM reads error text and uses it to retry with adjusted parameters or to report the failure accurately to the user. `"No driver found"` gives it nothing to work with; `"No active driver session. Use appium_session_management (action=create or action=attach), or pass a valid sessionId."` lets the model recover.

These principles are grounded in the MCP specification (<https://modelcontextprotocol.io/specification/2025-11-25/server/tools>).

---

## Tool Response Contract

Use the [shared response helpers](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/tool-response.ts) for new and existing tools.

The contract aligns with the MCP spec's distinction between **tool-execution errors** (the tool ran but the outcome is a failure) and **protocol errors** (malformed request, unknown tool).

### The rule

| Situation | What to return |
| --- | --- |
| Success | `{ content: [{ type: 'text', text: '...' }] }` — no `isError` field |
| Tool-execution error (no session, wrong platform, bad input past Zod, underlying Appium call failed) | `{ content: [{ type: 'text', text: '...' }], isError: true }` |
| Unknown tool / malformed request | Do nothing — FastMCP / MCP protocol layer handles this automatically |

**Never** throw for tool-execution errors. FastMCP will catch the throw and convert it to `isError: true`, but the resulting message gets prefixed with `"Tool 'xxx' execution failed: "`, which hurts the LLM's ability to parse the actual cause. Return the error explicitly.

Per the MCP TypeScript SDK spec:

> "Any errors that originate from the tool SHOULD be reported inside the result object, with `isError` set to true, _not_ as an MCP protocol-level error response. Otherwise, the LLM would not be able to see that an error occurred and self-correct."

### Shared helpers

Use the helpers in `src/tools/tool-response.ts` for every response. Do not hand-build `{ content: [...] }` objects in tool files, and do not call `getDriver()` directly — use `resolveDriver`.

```typescript
import {
  textResult,      // success: returns { content: [{type:'text', text}] }
  errorResult,     // failure: returns { content: [...], isError: true }
  toolErrorMessage, // normalize unknown error into a string
  resolveDriver,    // returns { ok: true, driver } | { ok: false, result }
  noActiveDriverSessionResult, // same "no session" copy as resolveDriver's error branch
  platformMismatch, // common "action=X is iOS-only" error helper
} from '../tool-response.js';
```

### Canonical tool body

See the [complete example](#quick-start-simple-tool) below. Await driver resolution before
accessing the driver. A persisted remote session may need to reconnect first.

### Why this matters

- Consistent error shape across all tools → simpler client behavior, clearer logs.
- `isError: true` is the signal the LLM uses to decide whether to retry with adjusted parameters. Losing that signal (by silently returning success-shaped text on failure) makes the agent hallucinate success.
- The `resolveDriver` + `errorResult` split produces clean, prefix-free error text that the LLM can actually parse.

---

## When to Create a New Tool vs. Consolidate

This is the most common design question in this repo. The project favors **consolidation of shared intents** (e.g. `appium_app_lifecycle` = app lifecycle with `action=activate|install|terminate|...`) but **separation of different intents** (e.g. `appium_mobile_device_control` ≠ `appium_mobile_device_info`).

### Decision rubric

Consolidate into one tool when **all** of these hold:

- The actions serve a **single user intent** at a conceptual level ("manage app lifecycle", "control the physical device", "interact with an element").
- The actions share **most** of their parameters (e.g. `id`, `name`, `sessionId`).
- Adding the action contributes **≤3 new conditional parameters** — fields only valid when `action=X`. More than that and the schema becomes noisy for every caller.
- The total number of actions stays **≤10**.

Keep tools separate when **any** of these hold:

- The actions reflect different intents (e.g. "mutate device state" vs "query device state").
- The actions have largely disjoint parameter sets.
- Consolidation would push the parent tool past ~15 total fields or ~10 actions.
- The actions happen at different points in a test flow (configuration vs. runtime vs. cleanup).

### Worked examples (from this repo)

- **`appium_app_lifecycle`** consolidates `activate / terminate / install / uninstall / list / is_installed / query_state / background / clear / deep_link`. All "app lifecycle", almost all share `id`/`name`. Good consolidation.
- **`appium_mobile_device_control`** (PR #259) consolidates `lock / unlock / shake / open_notifications` — all "control the physical device". Kept separate from `appium_mobile_device_info` (battery/model/time) which is "query device state" — different intent.
- **`appium_mobile_permissions`** should stay separate from `appium_app_lifecycle` (refer PR #270). Permissions is a distinct intent ("authorize app access") from lifecycle, and consolidation would add 7 permission-only fields, pushing `appium_app_lifecycle` past the rubric thresholds.

### When in doubt

Keep separate. The cost of splitting a tool later is low; the cost of bloating a shared tool is paid on every invocation by every caller.

---

## Writing Actionable Error Messages

The LLM reads your error text and either retries with adjusted parameters or reports the failure to the user. Error text is a contract with the LLM, not a log line for humans.

### Rules

1. **State what failed.** `"Failed to install app"`, not `"Error"`.
2. **State why.** Include the underlying cause from `toolErrorMessage(err)`.
3. **State what to try next, when recoverable.** `"Use appium_session_management (action=create or action=attach)"`, `"pass a valid sessionId"`, `"use a string like 'camera' instead of a number"`.
4. **Include the relevant parameter values** when they would help the LLM self-correct: session id, platform name, action name.
5. **No stack traces.** `toolErrorMessage` strips them; don't re-add them.

### Good vs. bad

| Bad | Good |
| --- | --- |
| `"No driver found"` | `"No active driver session. Use appium_session_management (action=create or action=attach), or pass a valid sessionId."` |
| `"Unsupported platform"` | `"action=shake is iOS-only. Current session platform is 'Android'."` |
| `"Failed"` | `"Failed to install app. ${toolErrorMessage(err)}"` |
| `"Invalid input"` | `"service must be a string name (e.g. 'camera', 'photos'), not a number."` |
| `"Error: undefined"` | (this should never happen — use `toolErrorMessage(err)`) |

### One more rule

Do not invent error prefixes per tool. Use the helpers. `errorResult(text)` prepends nothing; your text is the entire message the LLM sees.

---

## Adding New Tools

Tools are the core capabilities of Appium MCP. They define actions that can be performed on mobile devices.

### Quick Start: Simple Tool

This read-only example returns the current window dimensions. It illustrates the structure of
[appium_get_window_size](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/interactions/window-size.ts). Use the existing tool for
this operation in production.

```typescript
// src/tools/my-new-tool.ts
import type {ContentResult, FastMCP} from 'fastmcp';
import {z} from 'zod';

import {adapterFor} from '../drivers/adapter.js';
import {errorResult, resolveDriver, textResult, toolErrorMessage} from './tool-response.js';

export default function myNewTool(server: FastMCP): void {
  server.addTool({
    name: 'appium_my_new_tool',
    description: 'Read the current window dimensions for an active session.',
    parameters: z.object({
      sessionId: z.string().optional().describe('Defaults to the active session.'),
    }),
    annotations: {readOnlyHint: true, openWorldHint: false},
    execute: async (args): Promise<ContentResult> => {
      const resolved = await resolveDriver(args.sessionId);
      if (!resolved.ok) {
        return resolved.result;
      }
      try {
        const {width, height} = await adapterFor(resolved.driver).getWindowRect();
        return textResult(`Window size ${width} x ${height}`);
      } catch (err) {
        return errorResult(`Failed to read window size. ${toolErrorMessage(err)}`);
      }
    },
  });
}
```

### Registering the Tool

Add your tool to `src/tools/index.ts`:

```typescript
import myNewTool from './my-new-tool.js';

export default function registerTools(server: FastMCP): void {
  // ... existing code ...

  myNewTool(server); // Add this line

  // ... rest of the tools ...
}
```

### Tool Parameters

Use Zod schemas to define parameters:

```typescript
import { z } from 'zod';

parameters: z.object({
  // Required string parameter
  requiredString: z.string().describe('A required string parameter'),

  // Optional number parameter
  optionalNumber: z.number().optional().describe('An optional number'),

  // Enum parameter
  platform: z.enum(['ios', 'android']).describe('Target platform'),

  // Object parameter
  config: z
    .object({
      key: z.string(),
      value: z.string(),
    })
    .optional()
    .describe('Configuration object'),

  // Array parameter
  items: z.array(z.string()).describe('List of items'),
});
```

### Tool Annotations

Annotations help the AI understand when to use your tool:

- `readOnlyHint: true` - Use when the tool only retrieves/reads data without modifying state
- `readOnlyHint: false` - Use when the tool performs actions or modifications
- `openWorldHint: true` - Use when the tool requires knowledge beyond the codebase
- `openWorldHint: false` - Use for codebase-specific operations

### Common Patterns

#### 1. Resolving the driver (every tool that touches a session)

```typescript
import { resolveDriver } from '../tool-response.js';

const resolved = await resolveDriver(args.sessionId);
if (!resolved.ok) {
  return resolved.result; // actionable isError:true response
}
const { driver } = resolved;
```

Do **not** call `getDriver()` directly. `resolveDriver` centralizes the "no active session" error and produces a message the LLM can act on (including the `sessionId` when provided).

#### 2. Platform-specific tools

```typescript
import { getPlatformName, PLATFORM } from '../../session-store.js';
import { platformMismatch } from '../tool-response.js';

const platform = getPlatformName(driver);

if (platform === PLATFORM.android) {
  // Android-specific implementation
} else if (platform === PLATFORM.ios) {
  // iOS-specific implementation
} else {
  // Unknown/unsupported platform — return isError:true
  return errorResult(
    `Unsupported platform: ${platform}. Supported: Android, iOS.`
  );
}
```

If your tool only supports one platform, use the shared helper instead of hand-writing the message:

```typescript
if (platform !== PLATFORM.ios) {
  return platformMismatch('shake', 'iOS', platform);
  // -> "action=shake is iOS-only. Current session platform is 'Android'."
}
```

#### 3. Driver-specific commands

Call `adapterFor(driver)` from [drivers/adapter.ts](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/drivers/adapter.ts).
The adapter selects the embedded or remote implementation. Keep implementation-specific
commands in the corresponding driver component. When adding a shared operation, update the
[contract](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/drivers/types.ts) and [driver tests](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tests/driver-contract.test.ts).

Session creation belongs in [session/create.ts](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/session/create.ts). Tools should call the
session operations or the public facade. Avoid importing the factory, lifecycle manager or
internal registry directly.

---

## Adding New Resources

Resources provide contextual information to help the AI assist users better.

### Creating a Resource

```typescript
// src/resources/my-resource.ts
export default function myResource(server: any): void {
  server.addResource({
    uri: 'my://resource-uri',
    name: 'My Resource Name',
    description: 'Description of what this resource provides',
    mimeType: 'text/plain', // or 'application/json', 'text/markdown', etc.
    async load() {
      // Return the resource content
      return {
        text: 'Resource content here',
        // or
        // data: someJSONData,
      };
    },
  });
}
```

### Registering a Resource

Add your resource to `src/resources/index.ts`:

```typescript
import {log} from '../logger.js';
import myResource from './my-resource.js';

export default function registerResources(server: any) {
  myResource(server); // Add this line
  log.info('All resources registered');
}
```

### Resource Types

#### Text Resource

```typescript
{
  uri: 'doc://example',
  name: 'Example Resource',
  mimeType: 'text/plain',
  async load() {
    return { text: 'Simple text content' };
  }
}
```

#### JSON Resource

```typescript
{
  uri: 'data://example',
  name: 'Example Data',
  mimeType: 'application/json',
  async load() {
    return { data: { key: 'value' } };
  }
}
```

#### Markdown Resource

```typescript
{
  uri: 'doc://guide',
  name: 'Guide',
  mimeType: 'text/markdown',
  async load() {
    return { text: '# Markdown Content' };
  }
}
```

---

## Code Style Guidelines

### 1. File Naming

- Tools: `kebab-case.ts` (e.g., `prepare-ios-simulator.ts`)
- Resources: `kebab-case.ts` (e.g., `java-template.ts`)

### 2. Function Exports

Always export as default function:

```typescript
export default function myTool(server: FastMCP): void {
  // implementation
}
```

### 3. Error Handling

See [Tool Response Contract](#tool-response-contract) for the full contract. The short version:

- **Return** `errorResult(text)` for any error that happens inside your tool. Never `throw` for expected failures (missing session, wrong platform, bad input past Zod, underlying Appium call rejected).
- Use `resolveDriver` for the "no session" path — don't hand-roll the error.
- Use `toolErrorMessage(err)` in catch blocks.
- Make the error text actionable (see [Writing Actionable Error Messages](#writing-actionable-error-messages)).

See the [working handler](#quick-start-simple-tool) for an example.

### 4. Return Values

Always use the helpers. Do not hand-build response objects:

```typescript
// Good
return textResult('Device unlocked.');
return errorResult('action=shake is iOS-only. Current session platform is Android.');

// Bad — easy to forget isError, easy to get the shape wrong
return { content: [{ type: 'text', text: 'Device unlocked.' }] };
```

### 5. Async/Await

Await both `resolveDriver` and the adapter command. Keep the command inside the error handler
so a rejected promise becomes an actionable tool result.

### 6. Type Safety

Use proper TypeScript types — no `any` at tool boundaries:

```typescript
import type { ContentResult } from 'fastmcp';

const schema = z.object({sessionId: z.string().optional()});

execute: async (
  args: z.infer<typeof schema>,
  _context: Record<string, unknown> | undefined
): Promise<ContentResult> => {
  const resolved = await resolveDriver(args.sessionId);
  if (!resolved.ok) return resolved.result;
  const { driver } = resolved;
  // ...
};
```

Specifically:

- **Args**: `z.infer<typeof schema>` — keeps the tool body aligned with the schema.
- **Context**: `Record<string, unknown> | undefined` — the repo convention for the unused second arg.
- **Return**: `Promise<ContentResult>` from `fastmcp`.
- **Errors in catch blocks**: type as `unknown` and pass through `toolErrorMessage`.

---

## Examples

- [App lifecycle](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/app-management/app.ts) dispatches multiple actions from one schema.
- [Device controls](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/session/device-control.ts) gate actions by platform.
- [Session creation](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/session/create-session.ts) delegates to session operations.
- [Gestures](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/gestures/gesture.ts) route actions to handlers.
- [Test generation](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/test-generation/generate-tests.ts) returns instructions for the client.

---

## Testing Your Tool

### 1. Static checks

```bash
npm run check   # oxlint, oxfmt and Archward
npm run build   # tsc
npm run verify:names  # catch duplicate tool and plugin names
npm run audit:tools  # measure the built tools/list payload and enforce its size budget
```

The tool-footprint audit starts the built stdio server in headless, UI and UI-with-vision configurations. It checks discovery without calling a vision provider.

### 2. Unit test the response contract (recommended for non-trivial tools)

See the [alert tests](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tests/tools/interactions/handle-alert.test.ts) for a session-aware
tool. Mock dependencies before dynamically importing the handler. Exercise at least a missing
session, a successful command and a driver failure. Check `isError` and the returned content.
For session recovery, also cover the asynchronous [resolver](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/session/resolve.ts).

Run tests:

```bash
npm run test
```

### 3. Behavioral check with the MCP Inspector

```bash
npm run build
npm run inspect:built
```

- Invoke your tool with no active session → expect `isError: true` and an actionable message.
- Invoke your tool normally after creating a session → expect a clean success message.
- For platform-gated tools, invoke on the wrong platform → expect `isError: true` naming both the required and the current platform.

### 4. Log verification

Look for `[TOOL START]` and the completion record containing `tool`, `durationMs` and `isError`.
The [registration wrapper](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tools/index.ts) also logs `[TOOL ERROR]` for thrown exceptions.
Check that logs omit sensitive inputs.

---

## Formatting Best Practices

### Long Descriptions

For better readability when descriptions are long, use template literals with proper indentation:

**Bad (hard to read):**

```typescript
description: 'REQUIRED: First ASK THE USER which mobile platform they want to use (Android or iOS) before creating a session. DO NOT assume or default to any platform. You MUST explicitly prompt the user to choose between Android or iOS. This is mandatory before proceeding to use appium_session_management (action=create).',
```

**Good (readable):**

```typescript
description: `REQUIRED: First ASK THE USER which mobile platform they want to use (Android or iOS) before creating a session.
  DO NOT assume or default to any platform.
  You MUST explicitly prompt the user to choose between Android or iOS.
  This is mandatory before proceeding to use appium_session_management (action=create).
  `,
```

### Parameter Descriptions

For long parameter descriptions, also use template literals:

```typescript
parameters: z.object({
  platform: z.enum(['ios', 'android']).describe(
    `REQUIRED: Must match the platform the user explicitly selected via the select_device tool.
      DO NOT default to Android or iOS without asking the user first.`
  ),
});
```

---

## Further Reading

- [MCP specification — Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) — authoritative source for the tool response / `isError` contract.
- [MCP TypeScript SDK — `CallToolResult` JSDoc](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/packages/core/src/types/spec.types.ts) — same contract, with the SDK author's notes.
- [Handling tool calls and errors](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls) — how LLM clients use `isError` to self-correct, and guidance on instructive error text.
- [FastMCP source](https://github.com/punkpeye/fastmcp/blob/main/src/FastMCP.ts) — the framework this project uses; note how it auto-converts thrown errors into `isError: true` with a `"Tool 'x' execution failed: "` prefix (the reason we prefer explicit `errorResult`).

---
