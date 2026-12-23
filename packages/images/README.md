# Appium MCP images plugin

Use reference images to find and click elements or compare images without a vision model.
The MCP plugin sends image bytes to the selected Appium server for matching.

## Setup

Install the [Appium images plugin](https://github.com/appium/appium/tree/master/packages/images-plugin)
on the Appium server and enable it at startup.

```sh
appium plugin install images
appium --use-plugins=images
```

In a separate terminal, install both npm packages in the MCP working directory.
Set the image directory to a dedicated folder on the MCP host.

```sh
npm install appium-mcp @appium/mcp-images-plugin
APPIUM_MCP_IMAGES_DIR=/path/to/templates npx appium-mcp --plugin @appium/mcp-images-plugin
```

Create or attach a session with `appium_session_management` and a trusted
`remoteServerUrl` such as `http://127.0.0.1:4723`. Embedded drivers bypass Appium
server plugins. The tools use the active session unless you pass `sessionId`.
For on-screen matching the driver needs screenshot and window rectangle support.
Clicks also require the configured Appium image tap strategy (W3C actions by default).

Only put images you intend to share with the server in the directory. It defaults
to `./templates` under the MCP working directory. Use relative paths to PNG or JPEG
files up to 10 MiB each. Absolute paths, parent traversal and symlinks pointing
outside the directory are rejected.

## Find and click

Pass the same arguments to any of these tools. Crop a template from a screenshot
at the target device resolution for best results.

```json
{"imagePath":"login.png"}
```

| Tool | Result |
| --- | --- |
| `images_find_element` | Returns `{"elementId":"..."}` for the first match. |
| `images_find_elements` | Returns `{"elements":[{"elementId":"..."}]}` or an empty list of elements. |
| `images_click` | Finds the first match, clicks it and returns its element ID. |

Pass a returned ID as `elementUUID` to supported interaction tools in the same
session. A failed single lookup or click returns an MCP tool error.
Use Appium's `imageMatchThreshold` session setting to tune matching.

## Compare

Call `images_compare` with two paths. The plugin returns the Appium comparison
result as JSON. Optional `options` are passed to the selected comparison mode.

```json
{
  "firstImagePath": "screen.png",
  "secondImagePath": "login.png",
  "mode": "matchTemplate",
  "options": {"threshold": 0.9}
}
```

- `getSimilarity` (default) scores two equal-sized images.
- `matchTemplate` locates the second image inside the first.
- `matchFeatures` compares feature points for scaled or rotated images.
