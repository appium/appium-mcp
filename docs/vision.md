# Find an element by appearance

Try a [stable locator](locators.md) first. If only color, position or an icon
identifies the target, enable `appium_ai` in the standard catalog. Vision sends
a screenshot to the configured provider. Use test data and check provider costs.

## Enable vision

Merge these variables into the [server entry](getting-started.md#installation).
Use your provider's endpoint and keep the key out of version control.

```json
{
  "appium-mcp": {
    "env": {
      "AI_VISION_ENABLED": "true",
      "AI_VISION_API_BASE_URL": "https://dashscope.aliyuncs.com/compatible-mode/v1",
      "AI_VISION_API_KEY": "your_api_key_here"
    }
  }
}
```

Restart the server. Both API variables are required when vision is enabled.
Check `tools/list` for `appium_ai`. In an active session, [find and tap a target](examples.md#find-and-interact-with-elements)
using `action=find_element` and a visual description. The returned `ai-element:`
identifier describes screen coordinates. Find it again after the screen changes.

See [optional settings](configuration.md#environment-variables) or debug with MCP Inspector
in [English](AI_VISION_E2E_GUIDE_EN.md) or [中文](AI_VISION_E2E_GUIDE_CN.md).

## Model benchmarks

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

More models benchmarked can be found [here](https://github.com/appium/appium-mcp/blob/main/packages/appium-mcp/src/tests/benchmark_model/TEST_REPORT.md).

**Performance Features:**

- **Image Compression**: Automatically compresses screenshots to reduce API latency and token costs (50-80% size reduction)
- **Result Caching**: Caches results for 5 minutes using a module-level LRU cache (max 50 entries) that persists across tool calls, avoiding redundant API calls for identical screenshot + instruction pairs
- **Coordinate Handling**: In `normalized` mode (default), the model returns 0–1000 range coordinates that are automatically scaled to absolute pixel coordinates using the original image dimensions — independent of any image compression. In `absolute` mode, image resizing is disabled so the model's returned pixel coordinates always map directly to the original screen dimensions.
