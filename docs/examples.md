# Tool call examples

[Documentation](README.md) · [Quick start](getting-started.md#installation)

These examples use the [standard catalog](tools.md) with an active session. Substitute identifiers from your own app. Vision examples require [additional configuration](vision.md).

[First task](#first-task) · [Find and interact with elements](#find-and-interact-with-elements) · [Page source file output and filtered summaries](#page-source-file-output-and-filtered-summaries)

## First task

> On my selected Android emulator, open the test app, find its search field and search for Oslo.
> Report the first matching destination and leave the result visible.

Use a test app with a known result for Oslo. To check the workflow manually:

1. Find the search field with `appium_find_element` and pass its `elementId` as `elementUUID` to `appium_set_value`.
2. Enter `Oslo`. If the app requires submission, find the search button and tap it with `appium_gesture`.
3. Find the first result and read its label with `appium_get_text`. Compare it with the expected destination. If the list is empty, report that outcome.

To reuse the flow, [check the locators](locators.md) and [generate a test](generate-tests.md).

## Find and interact with elements

**Traditional Mode — prefer stable identifiers:**

Prefer `accessibility id`, then `id`. On Android, use `xpath` when neither identifier is available. On iOS, try `-ios predicate string` or `-ios class chain` before `xpath`.

```json
{
  "tool": "appium_find_element",
  "arguments": {
    "strategy": "accessibility id",
    "selector": "search-button"
  }
}
```

`appium_find_element` preserves its existing element ID and success message. When the driver returns additional fields, a JSON text block includes `{elementId, attributes}` with the original attribute names and values. MCP does not fetch extra attributes or change driver settings automatically.

For drivers that support `elementResponseAttributes`, enable richer responses for **both `appium_find_element` and `appium_find_elements`** with the existing Settings API. First call `appium_driver_settings` with `action=get` to record the current values, then update the settings. Choose attribute names supported by your driver; the following example uses XCUITest attributes:

```json
{
  "tool": "appium_driver_settings",
  "arguments": {
    "action": "update",
    "settings": {
      "shouldUseCompactResponses": false,
      "elementResponseAttributes": "attribute/name,label,enabled,attribute/visible"
    }
  }
}
```

These settings apply to the session. `attribute/name` requests the element's name attribute; the `name` response field can represent its element type. Attribute keys such as `attribute/visible` are preserved in the MCP response. Supported fields depend on the driver.

Find all matching elements after applying these settings:

```json
{
  "tool": "appium_find_elements",
  "arguments": {
    "strategy": "-ios predicate string",
    "selector": "type == 'XCUIElementTypeButton'"
  }
}
```

Example response (actual values depend on the app):

```json
{
  "elements": [
    {
      "elementId": "<webdriver-element-id>",
      "attributes": {
        "attribute/name": "menu",
        "label": "Menu",
        "enabled": true,
        "attribute/visible": true
      }
    }
  ]
}
```

Pass the chosen `elementId` as `elementUUID` to interaction tools. Each match keeps its own ID and attributes; compact responses omit `attributes`, and no matches returns `{"elements":[]}` successfully. Driver failures remain errors. Neither search tool makes additional attribute requests. Restore the recorded settings with `action=update` when richer responses are no longer needed (`shouldUseCompactResponses: true` disables the additional fields for drivers supporting this setting).

`xpath` fallback (when no accessibility id, resource-id, or iOS predicate works):

```json
{
  "tool": "appium_find_element",
  "arguments": {
    "strategy": "xpath",
    "selector": "//android.widget.Button[@text='Search']"
  }
}
```

**Scroll until element is on screen (`appium_gesture` / `scroll_to_element`):**

```json
{
  "tool": "appium_gesture",
  "arguments": {
    "action": "scroll_to_element",
    "strategy": "xpath",
    "selector": "//*[contains(@text,'My header')]",
    "direction": "down",
    "maxScrollAttempts": 40,
    "scrollDistancePreset": "medium"
  }
}
```

Use **`scrollDistance`** (0.05–1) instead of **`scrollDistancePreset`** when you want an exact fraction. Then call **`appium_find_element`** with the same `strategy` / `selector` to obtain the element id.

**AI Mode (Natural Language) — requires `AI_VISION_ENABLED=true`:**

When the AI tool is enabled, use **`appium_ai`** (not `appium_find_element`) for vision-based finding:

```json
{
  "tool": "appium_ai",
  "arguments": {
    "action": "find_element",
    "instruction": "yellow search button at the bottom of the screen"
  }
}
```

The returned UUID (`ai-element:x,y:bbox`) flows directly into `appium_gesture`:

```json
{
  "tool": "appium_gesture",
  "arguments": {
    "action": "tap",
    "elementUUID": "ai-element:540,2280:480,2240,600,2320"
  }
}
```

**More instruction examples:**

- `"username input field at top"`
- `"settings icon in top-right corner"`
- `"red delete button next to the item"`
- `"blue submit button at bottom"`
- `"profile picture in navigation bar"`

**When to reach for `appium_ai` vs `appium_find_element`:**

- **Prefer `appium_find_element`** whenever a stable accessibility id, resource-id, or unique text exists — faster, free, deterministic.
- **Use `appium_ai`** only when the element has no stable identifier, the page source is unavailable, or you must locate by visual cues (color, position, icon).
- See [AI Vision Element Finding](vision.md) for setup and configuration.

## Page source file output and filtered summaries

| Argument | Default | Behavior |
| --- | --- | --- |
| `saveToFile` | `false` | `false` returns the full source inline. `true` saves a fresh file and returns metadata. |
| `selector` | Omitted | XPath selecting elements; requires `saveToFile: true`. |
| `pattern` | Omitted | Case-sensitive literal substring of tag names or attribute values; requires `saveToFile: true`. Combines with `selector`. |
| `sessionId` | Active session | Selects the Appium session. |

By default, `appium_get_page_source` returns the full source inline. Use `saveToFile: true` when filtering. Only the returned summary is filtered.

For browsers and WebViews that support script execution, a filtered request saves the document element's HTML and searches its live DOM. The doctype and comments outside the root element are excluded from both. For example, `{"saveToFile": true, "selector": "//button"}` skips buttons inside inert `<template>` content even though the file includes that markup. The server evaluates XPath 3.1 locally. Native sessions use XML. If script execution is unavailable, the driver source must be parseable as XML for filtering.

For a web search by tag, use a simple selector such as `//button` or `//*` when it meets your needs. These searches avoid transferring a second copy of text and comments alongside the saved HTML. More complex selectors such as `//button[normalize-space(.)='Save']` still receive the text and comments needed for XPath evaluation.

Each save creates a new file on the **MCP server's filesystem** and returns JSON `{filepath, bytes}`. Files retain the `.xml` suffix even for HTML. Set `PAGE_SOURCES_DIR` to choose a directory (relative paths resolve from the server working directory). The default is the OS temporary directory. Files have unique names and owner-only permissions. Remove saved files when no longer needed.

With `NO_UI=true`, the default response still contains the full source and omits the additional HTML UI. File output requires `saveToFile: true` regardless of `NO_UI` and does not embed XML or HTML. Use the default inline mode when the client cannot access server files.

Save the full XML without returning its contents:

```json
{
  "tool": "appium_get_page_source",
  "arguments": {"saveToFile": true}
}
```

Example response (the path and byte count vary):

```json
{"filepath": "/tmp/page-source-<uuid>.xml", "bytes": 41312}
```

To inspect only part of the tree, pass `saveToFile: true` together with `selector` (an XPath selecting elements), `pattern` (a case-sensitive literal substring of tag names or attribute values), or both. Matching nodes include identifying attributes, visibility and bounds when present, plus explicitly visible siblings. Summaries are capped at 100 nodes including siblings and report `truncated`. No matches returns `matches: []`. Filters cannot be combined with `saveToFile: false`.

```json
{
  "tool": "appium_get_page_source",
  "arguments": {"saveToFile": true, "selector": "//*[@name='View All']"}
}
```

```json
{
  "tool": "appium_get_page_source",
  "arguments": {"saveToFile": true, "pattern": "Oslo"}
}
```
