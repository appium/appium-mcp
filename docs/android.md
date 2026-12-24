# Connect an Android emulator or device

The package includes UiAutomator2. For a device farm, use [Remote Appium](remote.md).

1. Install a [supported JDK](https://appium.github.io/appium-uiautomator2-driver/latest/getting-started/#system-requirements) on the MCP host. Set `JAVA_HOME` to the JDK root, the directory containing `bin/java`.
2. Install Android Studio, the Android SDK, platform tools and build tools. Set `ANDROID_HOME` to the SDK root and add its `platform-tools` directory to `PATH`.
3. Pass `JAVA_HOME` and `ANDROID_HOME` to the [MCP server process](setup.md#android). For [Codex CLI](setup.md#codex-cli), use the Android registration command.
4. Start an emulator or connect a device with USB debugging enabled. Run `adb devices` and confirm the target has status `device`.

## Start a session

In the [default client configuration](setup.md), ask the assistant to use `select_device`.
Match the serial from `adb devices` if several devices appear. Pass these arguments
to `appium_session_management` after selection.

```json
{"action":"create","platform":"android"}
```

[Check the window size and close the session](getting-started.md#verify-the-connection)
or [try an app task](examples.md#first-task).
