# Integrate agent mode in a host application

Use this guide when your application controls the MCP server or selects tools
for a model. For CLI setup, see [Choose a mode](experimental-agent-ui.md#choose-a-mode).

## Runtime modes

On a prepared device, start with `refs`. It exposes the same five tools as
[CLI Refs](experimental-agent-ui.md#start-standalone-refs). Use
`appium_session_management` to create or attach a session, then navigate with
`appium_agent_snapshot`, `appium_agent_actions`, `appium_agent_scroll` and, on Android,
[`appium_agent_tap_sequence`](experimental-agent-ui.md#follow-a-known-android-path).

Use the [client helper](#switch-tools-between-model-turns) with
`agent-focused` or `agent-trace`, or [switch the server catalog](#switch-the-server-catalog-at-runtime)
with `createAgentServer`. The [Auto CLI plugin](experimental-agent-ui.md#start-auto) provides the same fallback without a custom host.

| Mode | Default tools | When to use it |
| --- | ---: | --- |
| `refs` | 5 | Manage a session and operate the UI using refs. |
| `auto` | 5 → 15 | [Expand from Refs to Focused](#automatic-fallback-for-a-dedicated-server) when navigation stalls. |
| `focused` | 15 | Use the five Refs tools plus [ten more](experimental-agent-ui.md#focused-catalog) for app lifecycle, inspection and gestures. |
| `off` | 32 | Discover devices and use standard tools. |

The client helper can only select tools it discovered. If the host enables
`appium_agent_type`, the helper also includes it in `focused`.

**Upgrading a host that manages sessions itself?** Both `selectAgentTools(tools, 'refs')`
and the server's `refs` and `auto` modes now include `appium_session_management`
when available. To keep session control private, restrict the server's
[policy](plugins.md#compose-a-server-programmatically) to the tools clients may invoke.
For example, this host exposes only the three UI tools for a session it sets up internally.

```js
const server = await createAgentServer({
  mode: 'refs',
  policy: {allowTools: [/^appium_agent_(snapshot|actions|scroll)$/]},
});
```

For Auto fallback, include the desired Focused tools in the allowlist too.
With only UI tools allowed, `off` has no available tools and throws.

### Migrating from `interaction`

The six-tool `interaction` mode has been removed. Update the `mode` option in
`createAgentServer` and calls to `setMode` and `selectAgentTools`. The old value
raises `Unknown agent mode`.

- Choose `refs` if the host handles dialogs, keyboard dismissal and screenshots.
- Choose `focused` if the agent needs those tools. This also exposes
  app lifecycle, context switching, page source, element search and additional gestures.
  To retain the previous six tools, restrict the [server policy](plugins.md#compose-a-server-programmatically)
  to the three UI tools plus `appium_alert`, `appium_mobile_keyboard` and `appium_screenshot`.
- For automatic expansion from `refs` to `focused`, use `auto` on a dedicated server.
  The client helper accepts only the three fixed modes.

## Optional observations in an embedded host

Hosts that construct the plugin directly can opt into three independent features.
The Focused CLI profile exposes 15 tools by default.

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
Start with `refs` on a prepared device. Expand to `focused` for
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
available to **all connected clients**. Pass `mode` at startup or call
`server.setMode('refs')`, `server.setMode('focused')` or `server.setMode('auto')`
later. The default, `off`, provides standard tools for device setup. Switching
keeps the MCP connection and Appium session open.

### Automatic fallback for a dedicated server

Auto starts with the five Refs tools. When navigation stalls, the server
publishes the Focused catalog (15 tools by default). The client decides what
to do next. The server never retries an action.

Use Auto on a dedicated server because a change affects **every connection**.

1. Start [Auto from the CLI](experimental-agent-ui.md#start-auto) or use the [Node.js launcher](#nodejs-launcher) with `mode: 'auto'`.
2. Handle `notifications/tools/list_changed` by refreshing `tools/list` and updating the tools available to the model.
3. Use `appium_session_management` to [create or attach a session](remote.md#create-a-session). After the task, delete the session you created or detach from a borrowed session. The tool stays available through fallback.

See the [Roam extended flow](experimental-agent-results.md#roam-extended-flow) for a worked example.

#### When Auto expands

Any one of these conditions triggers the switch to Focused.

- A plain snapshot has neither controls nor eligible status text.
- Three consecutive plain snapshots in the same session show the same screen.
- A targeted scroll finishes without finding its label.
- Two attempts fail to resolve the same live selector before any action is dispatched.

A plain read is a call to `appium_agent_snapshot` with `{}` on the active session.
Asking for a diff with `since` or requesting status with `includeText: true` resets
the repeated-read counter. A form validation message alone does not trigger fallback.

The driver session stays open. The CLI keeps Focused active for the rest of the
server process. In a custom host, call `setMode('auto')`
to reset retry history and return to five tools, or `setMode('off')` to
use standard tools. Fixed modes keep their existing behavior.

Clients that cache discovery for a whole
turn must refresh before the next turn to use the additional tools.
In testing, Codex CLI 0.172.0 needed a fresh connection to discover the
extra tools. Keep the Appium session open across disconnects if needed
with `APPIUM_MCP_ON_CLIENT_DISCONNECT=skip` and clean up the session
when the task ends.
`selectAgentTools` on the client continues to select a fixed catalog.

<a id="manual-switching"></a>

### Node.js launcher

Save this launcher as `agent.mjs` in a project with `appium-mcp` installed.
Configure the client to run `node /absolute/path/to/agent.mjs`. For a fixed
five-tool catalog, replace `'auto'` with `'refs'`.

```js
import {configureStdioTransportLogging} from 'appium-mcp/core';
import {createAgentServer} from 'appium-mcp/experimental/agent-server';

configureStdioTransportLogging();
const server = await createAgentServer({mode: 'auto'});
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
