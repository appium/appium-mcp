# Connect a physical iOS device

On the Mac running Appium MCP, install Xcode 16 or later and sign in under
Xcode Settings → Accounts. Use the [default tools](setup.md) to prepare
a signed copy of WebDriverAgent (WDA).

## Prepare and start a session

1. Enable Developer Mode, pair the device with your Mac and use `select_device` to select it.
2. Call `appium_prepare_ios_real_device` with the device's `udid` to list provisioning profiles. Ask the user to choose a profile, highlighting entries with `recommendedForWda=true`.
3. Call the same tool with the same `udid` and the chosen `provisioningProfileUuid`. The tool caches the download and unsigned IPA by WDA version and signs the IPA on each run.
4. Once `ready` is `true`, serialize the returned `capabilitiesHint` object as a JSON string. Pass that string as `capabilities` to `appium_session_management` with `action=create` and `platform=ios` to install and launch WDA.

[Verify the session](getting-started.md#verify-the-connection) with
`appium_get_window_size`. If signing fails, [check the selected profile](troubleshooting.md#ios-preparation-fails).
