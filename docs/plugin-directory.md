# Plugin directory

Find a plugin for the Appium MCP server or [add your own](#add-a-plugin).
Plugins run in the server process. Review the code and permissions before loading one.

## Maintained by Appium

### Experimental Chrome DevTools Protocol

Use [CDP with Appium](experimental-cdp.md) to inspect and click elements in local
Chrome sessions and export Appium and CDP actions together as one WebdriverIO module.
Load it explicitly with `--plugin appium-mcp/experimental/cdp`.

### Documentation and skills

[**@appium/mcp-documentation**](https://www.npmjs.com/package/@appium/mcp-documentation)
adds `appium_documentation_query` for searching Appium documentation and
`appium_skills` for setup and troubleshooting instructions. Install it alongside
the server and enable it in the [MCP client configuration](features.md#documentation-tools-opt-in).

```sh
npm install appium-mcp @appium/mcp-documentation
APPIUM_MCP_DOCS_ENABLED=true npx appium-mcp
```

### Image matching

[**@appium/mcp-images-plugin**](https://github.com/appium/appium-mcp/tree/main/packages/images)
adds `images_find_element`, `images_find_elements`, `images_click` and `images_compare`.
Start Appium with the [images plugin](https://github.com/appium/appium/tree/master/packages/images-plugin)
enabled and connect with `remoteServerUrl`. Store templates in a dedicated directory
on the MCP host. The plugin sends the selected images to the Appium server.

```sh
npm install appium-mcp @appium/mcp-images-plugin
APPIUM_MCP_IMAGES_DIR=/path/to/templates npx appium-mcp --plugin @appium/mcp-images-plugin
```

### Experimental agent plugins

[Choose an agent plugin and see startup commands](experimental-agent-ui.md#choose-a-mode).
Use Refs or Focused to operate an app and [Trace](agent-trace.md) to diagnose a test run.
All three ship with `appium-mcp`. Load one per server.

## Community plugins

Community authors maintain these plugins independently. Follow each project's setup
instructions and report issues to its maintainers.

| Plugin and source | What it adds | Tested with | Setup |
| --- | --- | --- | --- |
| [Add the first community plugin](#add-a-plugin) | — | — | — |

## Add a plugin

1. [Edit this page on GitHub](https://github.com/appium/appium-mcp/edit/main/docs/plugin-directory.md)
   and add one row to **Community plugins** in alphabetical order. Replace the placeholder if yours is the first entry.
2. Link to the project and its installation instructions. Describe the tools or behavior
   it adds and name the Appium MCP version and platforms you tested.
3. Open a pull request. Include the plugin version and a short example showing how
   you verified it, such as a tool name returned by `tools/list`.

Copy this example row and replace the placeholders.

```markdown
| [My plugin](https://github.com/OWNER/REPO) | Adds a tool for collecting device logs. | appium-mcp 3.3.7 on Android | [Setup](https://github.com/OWNER/REPO#installation) |
```

Building a plugin? See the [plugin API](plugins.md) for module exports, registration
and tool allowlists.
