# Screen capture, vision and client features

[Documentation](README.md) · [Quick start](getting-started.md#installation)

Choose how to return screen data and which optional tools to expose. Check the [environment variable reference](configuration.md#environment-variables) for defaults.

[Screenshots](#screenshots) · [Screen Recording](#screen-recording) · [AI Vision Element Finding](#ai-vision-element-finding) · [MCP Apps Mode](#mcp-apps-mode) · [NO_UI Mode](#no_ui-mode) · [Documentation Tools (opt-in)](#documentation-tools-opt-in)

## Screenshots

Set the `SCREENSHOTS_DIR` environment variable to specify where screenshots are saved. If not set, screenshots are saved to the system temp directory (`os.tmpdir()`). Supports both absolute and relative paths (relative paths are resolved from the current working directory). The directory is created automatically if it doesn't exist.

## Screen Recording

Screen recordings are saved as MP4 files to the same directory as screenshots (`SCREENSHOTS_DIR`, or `os.tmpdir()` if not set).

- **iOS**: Requires [ffmpeg](https://ffmpeg.org/download.html) to be installed and available on `PATH`. The default codec is `libx264` with `yuv420p` pixel format for QuickTime compatibility.
- **Android**: Uses the built-in `screenrecord` command via UiAutomator2. No additional dependencies required.

To start recording, call `appium_screen_recording` with `action="start"`. You may provide `timeLimit` in seconds to limit the maximum recording duration, but the start call still returns immediately. To finalize the recording, save the video, and receive the file path, call `appium_screen_recording` again with `action="stop"`.

For iOS, `videoScale` accepts `width:height` with dimensions from 1 to 16384 (for example, `1280:720`). One dimension may be `-1` or `-2` to preserve the aspect ratio; `-2` also makes that dimension divisible by two. Scaling expressions and custom `videoFilters` are no longer supported by this MCP tool.

## AI Vision Element Finding

Configure AI-powered element finding using vision models. When enabled, a separate tool — **`appium_ai`** — is registered alongside `appium_find_element`. It exposes `action=find_element`, which locates UI elements from natural-language descriptions and returns a coordinate UUID (`ai-element:x,y:bbox`) that can be passed to `appium_gesture` (`tap` / `double_tap` / `long_press`).

**This feature is opt-in.** When `AI_VISION_ENABLED` is unset or `false`, the `appium_ai` tool is **not registered** and the LLM has no way to invoke vision-based finding — keeping `appium_find_element` purely traditional. This deliberate gating prevents the model from defaulting to a slow, paid vision call when a stable locator (accessibility id, resource-id, etc.) would do the job.

**Required Environment Variables:**

```json
{
  "appium-mcp": {
    "env": {
      "ANDROID_HOME": "/path/to/android/sdk",
      "AI_VISION_ENABLED": "true",
      "AI_VISION_API_BASE_URL": "https://dashscope.aliyuncs.com/compatible-mode/v1",
      "AI_VISION_API_KEY": "your_api_key_here"
    }
  }
}
```

If `AI_VISION_ENABLED=true` is set without both API vars, the server fails to start with a clear error message — misconfiguration is surfaced immediately rather than mid-test.

**Optional Environment Variables:**

See the [Environment Variables](configuration.md#environment-variables) table for the full list of `AI_VISION_*` options and their defaults.

**Supported Vision Model Providers:**

Based on benchmark testing, the following models are recommended:

1. **Qwen3-VL-235B-A22B-Instruct**
   - Provider: Alibaba Cloud DashScope
   - Accuracy: 100%
   - Speed: 12649ms
   - API: `https://dashscope.aliyuncs.com/compatible-mode/v1`

2. **gemini-3-flash-preview**
   - Provider: Google AI
   - Accuracy: 100%
   - Speed: 17353
   - API: `https://generativelanguage.googleapis.com/v1beta`

More models benchmarked can be found [here](https://github.com/appium/appium-mcp/blob/main/src/tests/benchmark_model/TEST_REPORT.md).

**Performance Features:**

- **Image Compression**: Automatically compresses screenshots to reduce API latency and token costs (50-80% size reduction)
- **Result Caching**: Caches results for 5 minutes using a module-level LRU cache (max 50 entries) that persists across tool calls, avoiding redundant API calls for identical screenshot + instruction pairs
- **Coordinate Handling**: In `normalized` mode (default), the model returns 0–1000 range coordinates that are automatically scaled to absolute pixel coordinates using the original image dimensions — independent of any image compression. In `absolute` mode, image resizing is disabled so the model's returned pixel coordinates always map directly to the original screen dimensions.

## MCP Apps Mode

`appium_get_page_source`, `appium_screenshot`, and `generate_locators` use static MCP App viewers by default when
the client advertises MCP Apps support.

In the Page Source Inspector, Search highlights matching text in the displayed XML. Press **Enter** to jump
to the next match or **Shift+Enter** for the previous match; navigation wraps and keeps the full XML visible.
The match counter shows your current position.

Enter text in Search and click **Find locators** to generate candidates for
matching elements. Search uses a case-insensitive literal substring of element types and attribute values
(such as name, label, text, and resource ID), including hidden elements and types such as iOS icons.
Generation fetches fresh XML from the device; the XML already displayed remains unchanged. An empty search
keeps the default driver-specific filter. UiAutomator2 and XCUITest native sessions use their mobile
control filters; Web contexts use HTML control filters. Other native drivers include XML elements
without requiring mobile tag names or clickable/focusable attributes (the `hierarchy` wrapper remains
excluded). The same search is available directly with
`generate_locators({query: "Calendar"})`.

Use **Preferred XPath attributes** in Locator Candidates to enter additional attribute names, separated
by commas (for example `AutomationId, data-testid`). XPath generation tries them in the specified order
before the built-in attributes, retaining the existing uniqueness checks and fallbacks. This changes
XPath candidate generation, not which elements are included. Leave it empty to keep the defaults.
The same option is available as `generate_locators({xpathAttributes: ["AutomationId", "data-testid"]})`.
Up to 20 names are accepted; XPath expressions and namespace prefixes are not supported.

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

**Benefits:**

- **Significantly Faster Response Times**: UI rendering and data processing are completely skipped, resulting in 50-80% faster tool responses depending on the operation.
- **Major Token Savings**: Eliminates 500-5000+ tokens per request by removing HTML UI components from responses, dramatically reducing LLM API costs.
- **Massive Bandwidth Reduction**:
  - Screenshots: Saves 1-5MB of base64-encoded image data per screenshot
  - Page source: Saves 50-200KB+ of duplicated XML data in HTML UI
  - Locators: Saves 10-100KB+ of element data in interactive UI
  - Device/App lists: Saves 5-50KB of HTML UI per selection
- **Lower Memory Usage**: Client applications consume less memory without HTML rendering and embedded data.
- **Perfect for Headless Environments**: Ideal for CI/CD pipelines, automated testing scripts, batch operations, or any scenario where visual UI feedback is not required.
- **Better Scalability**: Reduced resource consumption allows handling more concurrent sessions.

**Affected Tools:**

The following tools return lightweight text-only responses when NO_UI is enabled:

- `appium_screenshot` - Screenshot files are still saved to disk, but base64 data is not embedded in responses
- `appium_get_page_source` - Returns XML as text without interactive inspector UI by default. With `saveToFile: true`, returns the saved XML path and byte size instead; `NO_UI` does not enable file saving.
- `generate_locators` - Returns locator data as JSON without interactive UI
- `select_device` - Returns device list as text without picker UI
- `appium_session_management` (action=create) - Returns session info as text without dashboard UI
- `appium_context` - Returns context list as text with `action=list` without switcher UI
- `appium_app_lifecycle` (action=`list`) - Returns app list as JSON without interactive UI

**When to Enable NO_UI:**

- ✅ Automated test execution in CI/CD pipelines
- ✅ Batch processing multiple devices/sessions
- ✅ Cost-sensitive LLM API usage (reduces token consumption by 60-90%)
- ✅ Network-constrained environments
- ✅ Scripted automation where human interaction is not needed
- ❌ Interactive debugging and exploration (keep UI enabled for better experience)

## Documentation Tools (opt-in)

The documentation tools — `appium_documentation_query` (RAG search over the Appium docs) and `appium_skills` — live in a separate package, `@appium/mcp-documentation`, that carries a multi-megabyte embeddings cache and pulls in a heavy ML stack (`@xenova/transformers`, `@langchain/*`). To keep the default install lean, **this package is not a runtime dependency of appium-mcp and is never downloaded unless you opt in.** It is declared as an _optional peer dependency_.

Enabling the tools is a two-step opt-in:

**1. Install the optional package** (in the same project/environment as appium-mcp):

```bash
npm install @appium/mcp-documentation
```

Installing it with your own package manager dedupes against appium-mcp's existing dependencies, so only the genuinely new code is added.

**2. Set `APPIUM_MCP_DOCS_ENABLED`** in your MCP server config:

```json
{
  "appium-mcp": {
    "env": {
      "APPIUM_MCP_DOCS_ENABLED": "true",
      "ANDROID_HOME": "/path/to/android/sdk"
    }
  }
}
```

Behavior:

- **Unset / not truthy (default):** the documentation tools are **not registered**, and nothing related to them (cache, embeddings, ML dependencies) is loaded.
- **Truthy (`true`/`1`/`yes`/`on`):** the server registers the documentation tools if `@appium/mcp-documentation` is installed. If the flag is set but the package is **not** installed, the server starts normally **without** the documentation tools and logs a hint to run `npm install @appium/mcp-documentation`.

The gate is governed by the env var, not by mere presence of the package: with `APPIUM_MCP_DOCS_ENABLED` unset, the tools stay hidden even if the package happens to be installed.

Pre-installing it that way also avoids the first-run download delay.
