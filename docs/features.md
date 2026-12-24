# Capture the screen and configure viewers

<a id="screen-capture-vision-and-client-features"></a>

[Documentation](README.md) · [Quick start](getting-started.md#installation)

Choose how to return screen data and which optional tools to expose. Check the [environment variable reference](configuration.md#environment-variables) for defaults.

[Screenshots](#screenshots) · [Screen Recording](#screen-recording) · [AI Vision Element Finding](#ai-vision-element-finding) · [MCP Apps Mode](#mcp-apps-mode) · [NO_UI Mode](#no_ui-mode) · [Documentation Tools (opt-in)](#documentation-tools-opt-in)

## Screenshots

Call `appium_screenshot` with `{}` to capture the current screen. Pass `elementUUID` to capture a single element.

Set the `SCREENSHOTS_DIR` environment variable to specify where screenshots are saved. If not set, screenshots are saved to the system temp directory (`os.tmpdir()`). Supports both absolute and relative paths (relative paths are resolved from the current working directory). The directory is created automatically if it doesn't exist.

## Screen Recording

Screen recordings are saved as MP4 files to the same directory as screenshots (`SCREENSHOTS_DIR`, or `os.tmpdir()` if not set).

- **iOS**: Requires [ffmpeg](https://ffmpeg.org/download.html) to be installed and available on `PATH`. The default codec is `libx264` with `yuv420p` pixel format for QuickTime compatibility.
- **Android**: Uses the built-in `screenrecord` command via UiAutomator2. No additional dependencies required.

To start recording, call `appium_screen_recording` with `action="start"`. You may provide `timeLimit` in seconds to limit the maximum recording duration, but the start call still returns immediately. To finalize the recording, save the video, and receive the file path, call `appium_screen_recording` again with `action="stop"`.

For iOS, `videoScale` accepts `width:height` with dimensions from 1 to 16384 (for example, `1280:720`). One dimension may be `-1` or `-2` to preserve the aspect ratio; `-2` also makes that dimension divisible by two. Scaling expressions and custom `videoFilters` are no longer supported by this MCP tool.

## AI Vision Element Finding

[Enable vision and locate a control by appearance](vision.md).

## MCP Apps Mode

`appium_get_page_source`, `appium_screenshot`, and `generate_locators` use static MCP App viewers by default when
the client advertises MCP Apps support.

In the Page Source Inspector, Search highlights matching text in the displayed XML. Press **Enter** to jump
to the next match or **Shift+Enter** for the previous match; navigation wraps and keeps the full XML visible.
The match counter shows your current position.

Use **Find locators** to [generate and check candidates](locators.md#use-the-page-source-inspector) from a fresh page source.

The MCP Apps Page Source Inspector also offers **Take screenshot**. It refreshes XML, reads screen
size, and captures an image. Select an XML element in the preview to overlay its screen bounds;
Search narrows that element list. Bounds use `x`, `y`, `width`, `height` or Android's
`bounds="[left,top][right,bottom]"`. Hidden elements, missing or empty bounds, and offscreen elements
are reported without an overlay. Captures are sequential, not atomic: keep the device still and
recapture after navigation or rotation. Other coordinate formats and Web DOM layout are not inferred.

- Page source XML and generated locator JSON remain in their normal text results for the LLM. Their viewers read
  those existing results instead of receiving duplicated copies inside generated HTML.
- Saved screenshot base64 is delivered to the viewer through `structuredContent`, which MCP Apps keeps out of model
  context. The LLM still receives the saved file path. Explicit `returnRawBase64=true` calls keep their existing raw
  image result.

For clients with unreliable MCP Apps rendering, set `APPIUM_MCP_APPS_ENABLED` to `false` or `0`:

```json
{
  "appium-mcp": {
    "env": {
      "APPIUM_MCP_APPS_ENABLED": "false"
    }
  }
}
```

This keeps interactive UI enabled but forces the previous embedded viewers. The compatibility mode places viewer
data inside inline HTML and therefore uses more result tokens and bandwidth. With a synthetic 95,000-character page
source, the static mode reduced the result from approximately 267 KB to 95 KB (about 64%).

`NO_UI=true` or `NO_UI=1` takes precedence over this setting and disables both static and embedded UI.

## NO_UI Mode

Set the `NO_UI` environment variable to `true` or `1` to disable UI components and improve performance:

```json
{
  "appium-mcp": {
    "env": {
      "NO_UI": "true",
      "ANDROID_HOME": "/path/to/android/sdk"
    }
  }
}
```

For CI and scripts, this skips interactive viewers. The tools still return their underlying results.

- `appium_screenshot` - Screenshot files are still saved to disk, but base64 data is not embedded in responses
- `appium_get_page_source` - Returns XML as text without interactive inspector UI by default. With `saveToFile: true`, returns the saved XML path and byte size instead; `NO_UI` does not enable file saving.
- `generate_locators` - Returns locator data as JSON without interactive UI
- `select_device` - Returns device list as text without picker UI
- `appium_session_management` (action=create) - Returns session info as text without dashboard UI
- `appium_context` - Returns context list as text with `action=list` without switcher UI
- `appium_app_lifecycle` (action=`list`) - Returns app list as JSON without interactive UI

## Documentation Tools (opt-in)

[Install both packages](plugin-directory.md#documentation-and-skills) in the same
project. In your MCP client, replace the quick-start `npx` command and arguments
with the local server entry below. Use your absolute project path and keep any
existing environment variables.

```json
{
  "mcpServers": {
    "appium-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/project/node_modules/appium-mcp/dist/index.js"],
      "env": {"APPIUM_MCP_DOCS_ENABLED": "true"}
    }
  }
}
```

Restart the server and check `tools/list` for `appium_documentation_query` and
`appium_skills`. If both are missing, verify the entry point. A cached
`npx -y appium-mcp@latest` server can start without finding the plugin installed
in your project.
