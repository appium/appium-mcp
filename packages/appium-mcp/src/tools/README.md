# Tool implementation map

Start with [registration](index.ts) to see which handlers run for each server.
For tool names, parameters and examples, see the [user reference](https://github.com/appium/appium-mcp/blob/main/docs/tools.md).
For new handlers, follow the [contributor guide](https://github.com/appium/appium-mcp/blob/main/docs/CONTRIBUTING.md#adding-new-tools).

## Where to make a change

| Area | Entry points |
| --- | --- |
| Device selection and session management | [select_device](session/select-device.ts) and [session action dispatch](session/session.ts) |
| Device controls, settings and transfers | [Controls](session/device-control.ts), [device information](session/device-info.ts), [settings](session/driver-settings.ts), [files](session/file-transfer.ts) and [location](session/geolocation.ts) |
| WebDriverAgent setup | [Simulator](ios/prepare-ios-simulator.ts), [real device](ios/prepare-ios-real-device.ts) and [download](ios/download-wda.ts) |
| Gestures | [Action dispatch](gestures/gesture.ts), [schema](gestures/schema.ts), [handlers](gestures/handlers/), [drag and drop](gestures/drag-and-drop.ts) and [W3C actions](gestures/perform-actions.ts) |
| Element lookup | [Focused element](interactions/active-element.ts), [one match](interactions/find.ts), [all matches](interactions/find-elements.ts) and [vision](ai/ai.ts) |
| Text, keys and screen state | [Interaction handlers](interactions/) and [context switching](context/context.ts) |
| Page source | [Tool](interactions/get-page-source.ts), [file output](interactions/page-source-file.ts), [filtered summaries](interactions/page-source-summary.ts) and [usage examples](https://github.com/appium/appium-mcp/blob/main/docs/examples.md#page-source-file-output-and-filtered-summaries) |
| Applications | [Lifecycle actions](app-management/app.ts) and [permissions](app-management/permissions.ts) |
| Test generation | [Locators](test-generation/locators.ts) and [test templates](test-generation/generate-tests.ts) |

Experimental agent tools live in [experimental](../experimental/). The [documentation plugin](../documentation.ts)
loads separately when enabled. See [catalog options](https://github.com/appium/appium-mcp/blob/main/docs/plugins.md#experimental-native-ui-interactions).

## Session and driver boundaries

- Await `resolveDriver(args.sessionId)` from [tool-response.ts](tool-response.ts) and return `resolved.result` on failure.
- Use [driver adapters](../drivers/adapter.ts) for platform commands. Keep driver creation and connection logic in [session operations](../session/).
- Use the [session facade](../session-store.ts) for shared lifecycle operations. The internal registry and manager belong to the session layer.
- Register the handler through [index.ts](index.ts) so it uses the common logging wrapper. Follow the [response contract](https://github.com/appium/appium-mcp/blob/main/docs/CONTRIBUTING.md#tool-response-contract) and add [tests](https://github.com/appium/appium-mcp/tree/main/packages/appium-mcp/src/tests/tools).

Run `npm run check:architecture` from the repository root to check these boundaries.
