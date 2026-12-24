# Upgrading embedded sessions to Appium 4

The bundled drivers are UiAutomator2 9 and XCUITest 13. For both, specify W3C timeout values in milliseconds, for example `"timeouts": {"implicit": 5000}`. Appium MCP also accepts decimal integer strings for `implicit`, `pageLoad`, and `script` in embedded sessions. Appium 4 applies these timeouts during session creation. Remove `appium:eventTimings` from existing capability configurations.

For embedded iOS sessions, remove `nativeWebTapTabBarVisibility`, `nativeWebTapSmartAppBannerVisibility`, and `safariTabBarPosition` from initial settings and `appium_driver_settings` updates. MCP skips these former no-ops. Remove `appium:safariSocketChunkSize` as well. `appium:safariWebInspectorMaxFrameLength` applies only to simulators.

Plugins that call the embedded XCUITest driver through `ctx.session.getDriver()` can use `mobileLaunchApp(bundleId)` and `mobileTerminateApp(bundleId)` in place of the removed `launchApp()` and `closeApp()` methods. Remote sessions follow the capabilities and settings of their own server. See the [Appium 4 migration guide](https://appium.io/docs/en/latest/guides/migrating-3-to-4/) and [XCUITest 13 release notes](https://github.com/appium/appium-xcuitest-driver/releases/tag/v13.0.0).
