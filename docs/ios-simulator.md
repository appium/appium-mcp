# Connect an iOS simulator

On the Mac running Appium MCP, install Xcode and the iOS runtime you need.
Create a simulator in Xcode if you have none. Check that it appears in
`xcrun simctl list devices available`.

## Start a session

With the [default tools](setup.md), ask your assistant:

> Select my iPhone simulator and prepare it with WebDriverAgent. Create an iOS
> session, report the window size and delete the session you created.

1. `select_device` returns the simulator UDID.
2. Call `prepare_ios_simulator` with that `udid`. It boots the simulator and prepares WebDriverAgent (WDA).
3. Once `ready` is `true`, pass the entire `capabilitiesHint` object as a JSON string in `capabilities` to `appium_session_management` with `action=create` and `platform=ios`. Preserve numbers and booleans inside the string.

Expect a positive width and height. If setup stops, [check the failing WDA step](troubleshooting.md#ios-preparation-fails).
For a physical device, [prepare signed WDA](ios-device.md).
