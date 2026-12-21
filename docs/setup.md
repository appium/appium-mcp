# Device and client setup

[Documentation](README.md) · [Quick start](getting-started.md#installation)

For local automation, prepare the platform on the host that runs Appium MCP. For a remote server, skip the local device steps and [connect to the server](getting-started.md#start-a-session).

[Android](#android) · [iOS (macOS only)](#ios-macos-only) · [Cursor](#cursor) · [Gemini CLI](#gemini-cli) · [Claude Code CLI](#claude-code-cli) · [Upgrading embedded sessions to Appium 4](#upgrading-embedded-sessions-to-appium-4)

## Android

1.  Install Android Studio and the Android SDK.
2.  Set the `ANDROID_HOME` environment variable.
3.  Install the Android SDK platform tools and build tools. Add the `platform-tools` directory to `PATH`.
4.  Start an emulator or connect a physical device with USB debugging enabled.
5.  Run `adb devices` and confirm that your target appears with status `device`.

## iOS (macOS only)

1.  Install Xcode from the App Store.
2.  Install the Xcode Command Line Tools: `xcode-select --install`.
3.  Install iOS simulators through Xcode.
4.  For real device testing, enable Developer Mode on the device and sign in to your Apple ID in Xcode (Settings → Accounts). Use `appium_prepare_ios_real_device` to list provisioning profiles, then call it again with the selected profile to sign WebDriverAgent. Pass the returned capabilities to session creation.

## Cursor

The easiest way to install Appium MCP in Cursor IDE is using the one-click install button:

[![Install MCP Server](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en-US/install-mcp?name=appium-mcp&config=eyJkaXNhYmxlZCI6ZmFsc2UsInRpbWVvdXQiOjEwMCwidHlwZSI6InN0ZGlvIiwiZW52Ijp7IkFORFJPSURfSE9NRSI6Ii9Vc2Vycy94eXovTGlicmFyeS9BbmRyb2lkL3NkayJ9LCJjb21tYW5kIjoibnB4IGFwcGl1bS1tY3BAbGF0ZXN0In0%3D)

This will automatically configure the MCP server in your Cursor IDE settings. Make sure to update the `ANDROID_HOME` environment variable in the configuration to match your Android SDK path.

For manual setup, use the [stdio configuration](getting-started.md#installation).

## Gemini CLI

Use the Gemini CLI to add the Appium MCP server:

```bash
gemini mcp add appium-mcp npx -y appium-mcp@latest
```

This will automatically configure the MCP server for use with Gemini. Make sure to update the `ANDROID_HOME` environment variable in the configuration to match your Android SDK path.

## Claude Code CLI

Use the Claude Code CLI to add the Appium MCP server:

```bash
claude mcp add appium-mcp -- npx -y appium-mcp@latest
```

This will automatically configure the MCP server for use with Claude Code. Make sure to update the `ANDROID_HOME` environment variable in the configuration to match your Android SDK path.

## Upgrading embedded sessions to Appium 4

The bundled drivers are UiAutomator2 9 and XCUITest 13. For both, specify W3C timeout values in milliseconds, for example `"timeouts": {"implicit": 5000}`. Appium MCP also accepts decimal integer strings for `implicit`, `pageLoad`, and `script` in embedded sessions. Appium 4 applies these timeouts during session creation. Remove `appium:eventTimings` from existing capability configurations.

For embedded iOS sessions, remove `nativeWebTapTabBarVisibility`, `nativeWebTapSmartAppBannerVisibility`, and `safariTabBarPosition` from initial settings and `appium_driver_settings` updates. MCP skips these former no-ops. Remove `appium:safariSocketChunkSize` as well. `appium:safariWebInspectorMaxFrameLength` applies only to simulators.

Plugins that call the embedded XCUITest driver through `ctx.session.getDriver()` can use `mobileLaunchApp(bundleId)` and `mobileTerminateApp(bundleId)` in place of the removed `launchApp()` and `closeApp()` methods. Remote sessions follow the capabilities and settings of their own server. See the [Appium 4 migration guide](https://appium.io/docs/en/latest/guides/migrating-3-to-4/) and [XCUITest 13 release notes](https://github.com/appium/appium-xcuitest-driver/releases/tag/v13.0.0).
