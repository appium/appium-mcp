# Plugin API and agent catalogs

[Documentation](README.md) · [Quick start](getting-started.md#installation)

Browse the [plugin directory](plugin-directory.md) or [list your plugin](plugin-directory.md#add-a-plugin).

Load a plugin from the CLI or compose a custom server in code. For native UI workflows, compare the [catalog options](#experimental-native-ui-interactions) before choosing a plugin.

[Load plugins from the command line](#load-plugins-from-the-command-line) · [Restrict tool registration](#restrict-tool-registration) · [Experimental native UI interactions](#experimental-native-ui-interactions) · [Compose a server programmatically](#compose-a-server-programmatically) · [Stdio logging](#stdio-logging) · [Safe plugin surface](#safe-plugin-surface) · [Verify plugin and tool names](#verify-plugin-and-tool-names)

## Load plugins from the command line

Pass `--plugin` to start the standard server with a plugin, without writing a server bootstrap module. Repeat the option to load multiple plugins in order; both `--plugin <module>` and `--plugin=<module>` work with stdio and `--httpStream`:

```bash
appium-mcp --plugin ./checkout-plugin.mjs --plugin=@acme/appium-mcp-plugin
```

Each module must **default-export** either an `AppiumMcpPlugin` object or a plugin class whose constructor takes no arguments. For example, save this as `checkout-plugin.mjs`:

```javascript
export default class CheckoutPlugin {
  name = 'checkout-plugin';
  version = '1.0.0';

  register(registry) {
    registry.addTool({
      name: 'checkout_status',
      description: 'Return the checkout integration status.',
      execute: async () => ({content: [{type: 'text', text: 'Checkout plugin ready'}]}),
    });
  }
}
```

Use an exported object (for example, `export default new CheckoutPlugin(options)`) when a plugin needs constructor options. TypeScript plugins must be compiled to JavaScript before loading.

Relative paths and installed package names resolve from the working directory where `appium-mcp` is launched. Package names use Node's CommonJS resolution (`createRequire(...).resolve()`), including `require` or `default` export conditions and legacy `main` entries. Packages exposing only an `import` export must be loaded through an explicit file path (for example, `--plugin ./node_modules/my-plugin/plugin.mjs`) or a `file:` URL. Loading still uses dynamic `import()`, so ESM plugin files, including those with top-level `await`, remain supported.

Absolute paths and `file:` URLs are also accepted; absolute paths are recommended in MCP client configurations because the client's working directory can vary. The CLI does not install packages: install package plugins in that working directory first.

Plugins execute in the server process, so load only trusted files and packages and keep plugin logs on stderr when using stdio. A missing module or invalid plugin export stops startup with an error instead of silently omitting the plugin. The optional documentation plugin, when enabled, is registered before CLI plugins. The existing duplicate-name and lifecycle rules below apply.

## Restrict tool registration

Use the experimental `getToolAllowlist()` hook to limit which tools the server registers
at startup. A plugin can restrict the catalog without registering any tools of its own.

Save this example as `session-screenshot.mjs` in a project with `appium-mcp` installed.

```javascript
export default class SessionScreenshotPlugin {
  name = 'session-screenshot';
  version = '1.0.0';

  getToolAllowlist() {
    return [/^appium_session_management$/, /^appium_screenshot$/];
  }
}
```

Start the server from that directory.

```sh
npx appium-mcp --plugin ./session-screenshot.mjs
```

Call `tools/list` from your MCP client. You should see only `appium_session_management`
and `appium_screenshot`. A direct `tools/call` for `appium_get_window_size` returns
`Unknown tool`. The filter applies to whole tool names, so all actions of
`appium_session_management` remain available, including session deletion.

- Return an array of regular expressions. Use `^` and `$` to match an exact name.
  A tool needs to match at least one expression in each nonempty allowlist.
- **An empty array adds no restriction.** Omitting the hook has the same effect.
- The filter covers built-ins and tools from every plugin, including this one.
  To expose `checkout_status` from the [checkout example](#load-plugins-from-the-command-line),
  load both plugins and add `/^checkout_status$/` to the array.
- A [host policy](#compose-a-server-programmatically) or another plugin can narrow the list
  further. The hook cannot enable a tool excluded by another allowlist.

To change the catalog during a session, see [runtime modes](agent-host.md#runtime-modes).

## Experimental native UI interactions

[Choose an agent mode](experimental-agent-ui.md#choose-a-mode) and
[compare the tools each plugin registers](experimental-agent-ui.md#plugin-reference).
For an active session, you can [filter tools per client turn](agent-host.md#switch-tools-between-model-turns)
or [change the catalog for all connected clients](agent-host.md#switch-the-server-catalog-at-runtime).

## Compose a server programmatically

Use `appium-mcp/core` to compose the default Appium MCP server with custom business logic without maintaining a fork. Plugins can register MCP tools, prompts, resources, and resource templates, and can wrap tool execution with lifecycle hooks. Call hooks are tool-only: prompts, resources, and resource templates are registered with FastMCP but are not wrapped by `beforeCall` or `afterCall`.

`createAppiumMcpServer({ policy })` can also hide nonmatching tools and resources from MCP discovery. The factory is async, so await it before starting the returned server. Policy rules are regular expressions matched against tool and resource names exactly as registered. The policy is applied at registration time to both single and batch registration methods. Resource policy matches the resource `name` only; resources or resource templates without a string `name` cannot match a non-empty `allowResources` list.

```ts
import { createAppiumMcpServer } from 'appium-mcp/core';
import type {
  AppiumMcpPlugin,
  McpRegistry,
  ToolCallContext,
} from 'appium-mcp/core';
import { z } from 'zod';

class CheckoutPlugin implements AppiumMcpPlugin {
  readonly name = 'checkout-plugin';
  readonly version = '1.0.0';

  register(registry: McpRegistry): void {
    const parameters = z.object({ orderId: z.string() });
    registry.addTool({
      name: 'assert_checkout_summary',
      description:
        'Assert that the checkout summary screen shows an expected order ID.',
      parameters,
      execute: async (args) => {
        const { orderId } = parameters.parse(args);
        return {
          content: [
            { type: 'text', text: `Assert checkout order ${orderId}` },
          ],
        };
      },
    });
  }

  async beforeCall(ctx: ToolCallContext): Promise<void> {
    if (ctx.toolName === 'appium_gesture') {
      console.error(`[checkout-plugin] about to call ${ctx.toolName}`);
    }
  }
}

const server = await createAppiumMcpServer({
  plugins: [new CheckoutPlugin()],
  additionalInstructions: 'Custom checkout policies are active.',
  policy: {
    allowTools: [/^appium_session_management$/, /^assert_checkout_summary$/],
    allowResources: [/^Generate Code With Locators$/],
  },
});

await server.start({ transportType: 'stdio' });
```

### Filtering tool text

Pass a synchronous `maskToolText` function to filter string values in tool invocation
logs, internal MCP logs emitted by tool handlers, results and thrown messages for
one server. For example, a test server can use
`createAppiumMcpServer({maskToolText: text => text.replaceAll('demo-value', '[hidden]')})`.
The callback runs on tool results after plugin hooks, including early returns from
`beforeCall`. Tools and plugins still receive the original inputs. If result filtering
throws, the call fails with a generic error. With filtering enabled, thrown errors
become plain errors with filtered messages. This drops the original stack, cause,
and any framework-specific error details or behavior.

For diagnostics, the filter can receive the original text, including URL
credentials, before URL redaction. Keep it deterministic and never log its
input. The server still applies the filter to the URL-redacted text, even
when the original text did not match. When both filters change the original
text, the server compares the results of both orders. If they disagree, it
replaces the entire diagnostic string with `[REDACTED]`. Tools that call
`toolErrorMessage()` apply the filter before serializing the error, even
when it contains no URL. Make replacements idempotent because the result
filter can run again on the returned text.

The filter also applies to structured values and metadata, including identifiers and
URIs. Use narrow matches to preserve output schemas. Object keys, image and audio
payloads, resource blobs, saved files, and independent plugin and driver logs are
outside its scope. Configure those outputs separately.

For raw structured output, the server rebuilds its JSON text copy from the masked
values. **Text that a tool has already serialized is filtered as a string.**
This also applies to built-in tools. For example, `appium_find_elements` calls
`JSON.stringify` before returning its text block. An attribute containing
`pass"word` appears as `pass\"word` in that block. A literal replacement of
`pass"word` misses it, and a client parsing the JSON recovers the original value.

When you control the tool, mask sensitive fields before serialization. For existing
JSON text results, make `maskToolText` handle the escaped form as well. Test by
parsing the returned text and checking the decoded values. Plugins that stream
text must also handle values split across chunks.

FastMCP runs output schema validation after the filter, so schema defaults and
transforms must not add secrets. Telemetry has separate settings.

## Stdio logging

`start({ transportType: 'stdio' })` automatically configures Appium and WebDriver logging before the stdio transport starts, keeping stdout reserved for JSON-RPC. You normally do not need to configure logging separately.

In stdio mode, `WDIO_LOG_LEVEL` values that would write verbose output to stdout (`trace`, `debug`, and `info`) are clamped to `warn`. Quieter `error` and `silent` values are preserved. This behavior only applies to stdio; `httpStream` logging is unchanged.

For advanced integrations that need to configure logging explicitly, `configureStdioTransportLogging()` is exported from `appium-mcp/core`. Call it before starting stdio work; calling `server.start({ transportType: 'stdio' })` already invokes it automatically.

Plugin lifecycle:

- `getInteractionInstructions()` can supply the UI interaction guidance sent to MCP clients. The server uses the first registered plugin that provides this hook and appends any caller-supplied `additionalInstructions`.
- [`getToolAllowlist()`](#restrict-tool-registration) filters tool names before built-in and plugin tools are registered.
- `register(registry, core)`: called during server construction. Register custom tools, prompts, resources, and resource templates here.
- `initialize(ctx)`: called lazily on the first MCP client connection. Use it for async setup such as artifact storage or internal service clients.
- `beforeCall(ctx)`: called before a registered MCP tool executes. Return a `ToolCallResult` to short-circuit the tool. This hook only applies to tools, not prompts, resources, or resource templates.
- `afterCall(ctx, result)`: called after a registered MCP tool executes. Return a modified `ToolCallResult` to decorate or replace the response. This hook only applies to tools, not prompts, resources, or resource templates.
- `destroy()`: called after the last MCP client disconnects.

## Safe plugin surface

The supported plugin API is intentionally small:

| Surface                   | Safe methods                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `McpRegistry`             | [`addTool`](https://github.com/punkpeye/fastmcp#tools), [`addTools`](https://github.com/punkpeye/fastmcp#tools), [`addPrompt`](https://github.com/punkpeye/fastmcp#prompts), [`addPrompts`](https://github.com/punkpeye/fastmcp#prompts), [`addResource`](https://github.com/punkpeye/fastmcp#resources), [`addResources`](https://github.com/punkpeye/fastmcp#resources), [`addResourceTemplate`](https://github.com/punkpeye/fastmcp#resource-templates), [`addResourceTemplates`](https://github.com/punkpeye/fastmcp#resource-templates) |
| `AppiumMcpCore`           | `getSessionId()`, `getSessionInfo(sessionId?)`, `getDriver(sessionId?)`, `listSessions()`                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ToolCallContext.session` | `getSessionId()`, `getSessionInfo(sessionId?)`, `getDriver(sessionId?)`, `listSessions()`                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PluginContext`           | `core`, `plugins`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

`McpRegistry` methods delegate to the matching FastMCP registration APIs, so their object shapes follow FastMCP's documented tool, prompt, resource, and resource-template definitions. Appium MCP wraps registered tools with plugin call hooks, but prompts and resources are registered directly with FastMCP.

Each plugin name should be unique within the server. If two plugins use the same `name`, Appium MCP keeps the first plugin registered for that name and skips later plugins with a warning. Use a stable, package-style or organization-prefixed name, such as `acme-checkout-plugin`, to avoid collisions when composing plugins from multiple teams.

Each tool name should also be unique across all plugins and the core server. Tool names follow FastMCP behavior, not plugin-name behavior: when a tool is registered with the same `name` as an existing tool, FastMCP replaces the earlier tool definition with the later one. Appium MCP registers built-in tools before plugin tools, which means a plugin tool that uses the same name as a built-in tool replaces the built-in tool. Appium MCP tools usually have an `appium_` prefix, so plugin tool names should use that pattern only when they intentionally override a core tool.

## Verify plugin and tool names

Use `verifyAppiumMcpNames` before publishing or deploying a custom plugin setup. It registers your plugin capabilities into a lightweight collector, registers the Appium MCP core tools, and reports duplicate plugin names, duplicate tool names, and registration errors without starting the MCP server.

The recommended approach is to verify the same plugin array you pass to `createAppiumMcpServer({ plugins })`. This preserves your real plugin instances and order:

```ts
import {
  formatVerificationReport,
  verifyAppiumMcpNames,
} from 'appium-mcp/core';
import { plugins } from './plugins.js';

const report = verifyAppiumMcpNames({ plugins });

console.log(formatVerificationReport(report));
process.exit(report.ok ? 0 : 1);
```

When you provide multiple plugins, order is preserved. Plugins are verified in array order after the `appium-mcp core` tools. This matters because Appium MCP keeps the first plugin for a duplicate plugin name and skips later plugins with the same name, while duplicate tool names follow FastMCP's later-registration-wins behavior. Tool names still need to be unique across all loaded plugins and `appium-mcp core`; the verifier reports any collisions it finds.

The report labels this package's own shipped tools as `appium-mcp core`. Plugin sources are labeled as `plugin:<name>` with the plugin version.

Treat anything outside `appium-mcp/core` as internal. In particular, plugins should not rely on private server internals, internal session-store modules, tool implementation files, or the raw FastMCP server instance. If a plugin needs another stable primitive, open an issue so it can be added to `AppiumMcpCore` or `McpRegistry` deliberately.

See [examples/plugin-example.ts](https://github.com/appium/appium-mcp/blob/main/examples/plugin-example.ts) for a fuller cookbook with tools, prompts, resources, resource templates, call hooks, and lifecycle setup.
