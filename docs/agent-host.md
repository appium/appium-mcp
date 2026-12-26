# Integrate agent mode in a host application

Use this guide when your application controls the MCP server or selects tools
for a model. For CLI setup, see [Choose a mode](experimental-agent-ui.md#choose-a-mode).

## Runtime modes

Start with `refs` for an active session or `focused` for session management and device inspection.
Use `off` for standard tools and `auto` for server-managed fallback.

In `refs`, the agent gets only the three UI tools. The host owns session setup and cleanup. To let the agent manage
sessions directly, start the [standalone Refs plugin](experimental-agent-ui.md#start-standalone-refs)
and use its four tools without applying the `refs` filter.

Use the [client helper](#switch-tools-between-model-turns) with
`agent-focused` or `agent-trace`, or [switch the server catalog](#switch-the-server-catalog-at-runtime)
with `createAgentServer`. Only the server supports `auto`.

| Mode | Visible agent tools | Available standard tools | Total tools | Recommended use case |
| --- | --- | --- | ---: | --- |
| `off` | None | All 32 | 32 | Discover and prepare devices. |
| `refs` | `snapshot`, `actions`, `scroll` | None | 3 | Navigate an active session with the smallest catalog. |
| `focused` | `snapshot`, `actions`, `scroll` | Session management and [9 more](experimental-agent-ui.md#focused-catalog) | 13 | Manage sessions and apps or use gestures and inspection tools. |
| `auto` | `snapshot`, `actions`, `scroll` | None initially, then 10 | 3 → 13 | [Expand from Refs to Focused](#automatic-fallback-for-a-dedicated-server) when the client can refresh its tool list. |

The client helper can only select tools it discovered. If the host enables
`appium_agent_type`, the helper also includes it in `focused`.

### Migrating from `interaction`

The six-tool `interaction` mode has been removed. Update the `mode` option in
`createAgentServer` and calls to `setMode` and `selectAgentTools`. The old value
raises `Unknown agent mode`.

- Choose `refs` if the host handles dialogs, keyboard dismissal and screenshots.
- Choose `focused` if the agent needs those tools. This also exposes session management,
  app lifecycle, context switching, page source, element search and additional gestures.
  To retain the previous six tools, restrict the [server policy](plugins.md#compose-a-server-programmatically)
  to the three UI tools plus `appium_alert`, `appium_mobile_keyboard` and `appium_screenshot`.
- For automatic expansion from `refs` to `focused`, use `auto` on a dedicated server.
  The client helper accepts only the three fixed modes.

## Optional observations in an embedded host

Hosts that construct the plugin directly can opt into three independent features.
The Focused CLI profile exposes 13 tools by default.

```js
import AgentFocusedPlugin from 'appium-mcp/experimental/agent-focused';

const plugin = new AgentFocusedPlugin({
  iosTextInput: true,
  iosInputRefs: true,
  observeGestures: true,
});
```

- `iosTextInput` adds `appium_agent_type`. Focus a non-secure native iOS text
  input first. Pass `text` to insert, or also pass `replace: true` to clear first.
  The response compares the entire resulting value with the supplied string.
  Inserting into existing text can legitimately return `different`. Inspect the
  screen before retrying if the value differs or readback is unavailable.
- `iosInputRefs` uses a placeholder to identify an otherwise unlabeled iOS
  text or search field when the placeholder identifies a unique control.
- `observeGestures` appends a snapshot to successful gesture and pointer action
  results when available. Use its new snapshot ID for subsequent refs. A screen
  in transition may still need another observation. If the result has no
  snapshot, request one before using refs.

## Switch tools between model turns

If the client needs all standard tools for setup, start the server with
[`agent-trace`](agent-trace.md). Each fixed mode filters out the three runner tools.
On a prepared device, `agent-focused` suffices for switching between `refs` and
`focused`. In that case `off` selects only the ten available standard tools. Keep
the full list returned by `tools/list` and choose a subset for each model turn.
The client can switch modes without reconnecting or losing the Appium session.

```ts
import {selectAgentTools} from 'appium-mcp/experimental/agent-tools';

const {tools} = await client.listTools();
const setup = selectAgentTools(tools, 'off');
const navigation = selectAgentTools(tools, 'refs');
const fallback = selectAgentTools(tools, 'focused');
```

Pass the selected definitions to your model and dispatch only calls from that
selection. Use the original list for each switch. Collect all pages if the
server paginates, and refresh the list when the server reports a change.
Start with `refs` when a session already exists. Expand to `focused` for
system alerts, keyboard dismissal or a screenshot. After using standard tools
to change the screen, take a fresh snapshot before using refs again. Built-in
gestures, text entry, context switches, alert responses and app changes
invalidate old refs even if the command fails.

This helper filters model input. It leaves the server's registered tools and
permissions unchanged. A client connected to `agent-focused` can only select
from its restricted catalog. Clients with a fixed tool list can choose the
[startup profiles](experimental-agent-ui.md#plugin-reference).

## Switch the server catalog at runtime

When you control the server host, use `createAgentServer` to change the tools
available to **all connected clients**. Start in `off` for device setup. Once a
session exists, the host can call `server.setMode('refs')` for native interaction
and `server.setMode('off')` to restore standard tools. Both calls keep the MCP
connection and Appium session open. Use `server.setMode('focused')` for direct access to the
additional tools or `server.setMode('auto')` for automatic fallback.

### Automatic fallback for a dedicated server

**Standalone Refs exposes four tools. Auto starts with three.**
The CLI plugin includes `appium_session_management`. Auto starts in the host's
`refs` selection with only `appium_agent_snapshot`, `appium_agent_actions` and
`appium_agent_scroll`. If navigation stalls, the server switches to `focused`
(13 tools by default, including session management). Auto changes which tools
the client can discover. It never retries an action.

Use Auto on a dedicated server with a client that refreshes its tool list.
It affects **every connection**. There is no `agent-auto` CLI plugin.

1. Start with `await createAgentServer({mode: 'off'})`. Have the host [create or attach a session](remote.md#create-a-session) through `appium_session_management`.
2. Register a handler for `notifications/tools/list_changed` before calling `server.setMode('auto')`. Refresh `tools/list` on every change. Give the model the active UI tools and keep setup and cleanup lists in the host.
3. In a cleanup block, call `server.setMode('off')` and refresh the tool list. Use `appium_session_management` to delete sessions you created or detach from borrowed sessions.

See the [Node.js launcher](#manual-switching) and the [Roam extended flow](experimental-agent-results.md#roam-extended-flow) for a worked example.

#### When Auto expands

Any one of these conditions triggers the switch to Focused.

- A plain snapshot has neither controls nor eligible status text.
- Three consecutive plain snapshots in the same session show the same screen.
- A targeted scroll finishes without finding its label.
- Two attempts fail to resolve the same live selector before any action is dispatched.

A plain read is a call to `appium_agent_snapshot` with `{}` on the active session.
Asking for a diff with `since` or requesting status with `includeText: true` resets
the repeated-read counter. A form validation message alone does not trigger fallback.

The driver session stays open. Focused remains active until the host changes modes. Call `setMode('auto')`
to reset retry history and return to three tools, or `setMode('off')` to
use standard tools. Fixed modes keep their existing behavior.

Clients that cache discovery for a whole
turn must refresh before the next turn to use the additional tools.
In testing, Codex CLI 0.172.0 needed a fresh connection to discover the
extra tools. Keep the Appium session open across disconnects if needed
with `APPIUM_MCP_ON_CLIENT_DISCONNECT=skip` and clean up the session
when the task ends.
`selectAgentTools` on the client continues to select a fixed catalog.

### Manual switching

For example, this dedicated Node.js launcher toggles between standard tools
and automatic fallback on `SIGHUP` on macOS or Linux. Save it as
`agent.mjs` in a project with `appium-mcp` installed and configure the client to run `node /absolute/path/to/agent.mjs`.
Send `kill -HUP <launcher-pid>` once after session setup and once before cleanup.
Use the PID of the Node.js launcher. For a fixed three-tool catalog, replace `'auto'` with `'refs'`.

```js
import {configureStdioTransportLogging} from 'appium-mcp/core';
import {createAgentServer} from 'appium-mcp/experimental/agent-server';

configureStdioTransportLogging();
const server = await createAgentServer({mode: 'off'});
let active = false;
process.on('SIGHUP', () => {
  active = !active;
  server.setMode(active ? 'auto' : 'off');
});
await server.start({transportType: 'stdio'});
```

The factory registers the shared UI tools internally. Pass host restrictions in `policy`
at creation time. Every selection uses only tools admitted at startup. Invalid
or empty selections throw and leave the previous catalog intact. A hidden tool
cannot be invoked by name. An action already in progress can finish.

Clients must refresh `tools/list` on `notifications/tools/list_changed`.
The host publishes the new selection once, including when switching between
disjoint catalogs. Selecting the same tools after policy filtering sends no
notification. Each tool keeps its original access checks when it returns.
Only the host chooses the switching policy. With automatic fallback enabled, a request from one client can expand discovery for all clients.
[Tool discovery rules](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
For independent choices on a shared server, use the client helper above.
