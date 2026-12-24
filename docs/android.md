# Connect an Android emulator or device

Install a JDK on the machine running Appium MCP. The package includes UiAutomator2.
For a device farm, use [Remote Appium](remote.md).

1.  Install Android Studio and the Android SDK.
2.  Set the `ANDROID_HOME` environment variable.
3.  Install the Android SDK platform tools and build tools. Add the `platform-tools` directory to `PATH`.
4.  Start an emulator or connect a physical device with USB debugging enabled.
5.  Run `adb devices` and confirm that your target appears with status `device`.

## Start a session

In the [default client configuration](setup.md), ask the assistant to use `select_device`.
Match the serial from `adb devices` if several devices appear. Pass these arguments
to `appium_session_management` after selection.

```json
{"action":"create","platform":"android"}
```

[Check the window size and close the session](getting-started.md#verify-the-connection)
or [try an app task](examples.md#first-task).
