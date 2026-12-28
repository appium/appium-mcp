# Generate and verify locators

Open the target screen in a [session](getting-started.md#start-a-session).
With the default catalog, call `generate_locators` with `{}` for the screen
or narrow the candidates by passing a search term.

```json
{"query":"Calendar"}
```

In a browser or WebView, `generate_locators` reads element names, attributes
and parent relationships from the current document with a fixed WebDriver
script. This keeps HTML such as SVG references and framework attributes
intact and skips inert template contents. The script adds request bytes but
avoids transferring text nodes and inline script bodies. Query terms and
XPath attribute preferences stay on the MCP server.

Native contexts use page source. Web drivers without script support also
fall back to page source, where complex HTML may fail to parse.

## Check a candidate

Use [`appium_find_elements`](examples.md#find-and-interact-with-elements) with
the candidate strategy and selector. For example, if the app exposes a
`Calendar` accessibility ID, try the following arguments.

```json
{"strategy":"accessibility id","selector":"Calendar"}
```

Check that exactly one element matches and that it is the intended control.
If multiple elements match, refine the selector. Use the locator in your
[test](generate-tests.md). An element ID only identifies the live element.

## Use the Page Source Inspector

In a [compatible client](features.md#mcp-apps-mode), open `appium_get_page_source`.
Enter text in Search and click **Find locators** to generate candidates for
matching elements. Search uses a case-insensitive literal substring of element types and attribute values
(such as name, label, text, and resource ID), including hidden elements and types such as iOS icons.
Generation fetches fresh XML from the device; the XML already displayed remains unchanged. An empty search
keeps the default driver-specific filter. UiAutomator2 and XCUITest native sessions use their mobile
control filters; Web contexts use HTML control filters. Other native drivers include XML elements
without requiring mobile tag names or clickable/focusable attributes (the `hierarchy` wrapper remains
excluded).

Use **Preferred XPath attributes** in Locator Candidates to enter additional attribute names, separated
by commas (for example `AutomationId, data-testid`). XPath generation tries them in the specified order
before the built-in attributes, retaining the existing uniqueness checks and fallbacks. This changes
XPath candidate generation, not which elements are included. Leave it empty to keep the defaults.
The same option is available as `generate_locators({xpathAttributes: ["AutomationId", "data-testid"]})`.
Up to 20 names are accepted; XPath expressions and namespace prefixes are not supported.
