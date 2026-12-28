# Connect an iOS simulator

On the Mac running Appium MCP, install Xcode and the iOS runtime you need.
Create a simulator in Xcode if you have none. Check that it appears in
`xcrun simctl list devices available`.

## Start a session

With the [default tools](setup.md), ask your assistant:

> Select my iPhone simulator and prepare it with WebDriverAgent. Create an iOS
> session, report the window size and delete the session you created.

1. `select_device` returns the simulator UDID.
2. Call `prepare_ios_simulator` with that `udid`. For Apple TV, also set `platform=tvos`. The tool boots the simulator and resolves a cached or downloaded WebDriverAgent (WDA) bundle. You can supply a local `.app` via `APPIUM_MCP_WDA_APP_PATH`.
3. Once `ready` is `true`, pass the entire `capabilitiesHint` object as a JSON string in `capabilities` to `appium_session_management` with `action=create` and `platform=ios` on the same Mac. Preserve the boolean value of `appium:usePreinstalledWDA` and the local path in `appium:prebuiltWDAPath`.

`ready` means preparation is complete. The tool reports `wda_install` as
`skipped` and no longer returns a WDA URL or port. At session creation,
XCUITest checks [runtime support for preinstalled WDA](https://appium.github.io/appium-xcuitest-driver/latest/guides/run-preinstalled-wda/)
and installs and launches WDA even if the bundle was cached.
Wait for session creation to succeed before sending commands.

For embedded iOS and tvOS sessions, MCP expands `appium:options` before
choosing how to start WDA and assigning ports. Within the same capability
object, grouped values take precedence over top-level values. Session input
overrides configuration defaults subject to the configured tool input rules.

To boot only, use `skipWda=true`. This omits the WDA capabilities. Use this
option with your own XCUITest configuration if the driver rejects the runtime, or when
connecting to an external WDA with `appium:webDriverAgentUrl`.

Expect a positive width and height. If setup stops, [check the failing WDA step](troubleshooting.md#ios-preparation-fails).
For a physical device, [prepare signed WDA](ios-device.md).
