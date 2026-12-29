# Sessions and capabilities

[Documentation](README.md) · [Quick start](getting-started.md#installation)

Start with [session creation and attachment](getting-started.md#start-a-session). Review the [remote server trust model](security.md#remote-server-security-and-trust-model) before passing a remote URL.

[Capabilities](#capabilities) · [Multi-session and `sessionId`](#multi-session-and-sessionid) · [Session persistence](#session-persistence) · [Client disconnect](#client-disconnect) · [Remote Appium, CI, and device farms](#remote-appium-ci-and-device-farms)

## Reuse a local Android session

Start a **private stdio server** with `npx appium-mcp --local-tasks` (or set
`localTasks: true` in `createAppiumMcpServer`). Keep the same connection for
successive tasks from one trusted client. Run one task at a time.

Create an embedded UiAutomator2 session with an explicit device, app and
`appium:noReset` set to `true`. For the next task, call
`appium_session_management` with the active session ID and the same capabilities.

```json
{
  "action": "reuse",
  "platform": "android",
  "sessionId": "<id returned by create>",
  "capabilities": "{\"appium:udid\":\"emulator-5554\",\"appium:appPackage\":\"com.example.app\",\"appium:noReset\":true}"
}
```

Reuse checks the original resolved capabilities, native context and driver
responsiveness. If configuration overrides the requested device, package or
reset policy, reuse fails before probing the driver. It preserves app data, permissions and driver settings. Reset
the app separately if needed. Fetch a fresh snapshot and resolve elements again.
Refs and Focused invalidate cached snapshots on a reuse attempt, even if a
check fails. A failed check never creates or deletes a session. Inspect the
session before deciding whether to recreate it. Delete your session after the
last task.

This option is off by default. It excludes HTTP, remote and attached sessions.
It does not isolate users or verify the foreground app.

## Capabilities

To reuse capabilities across sessions, set `CAPABILITIES_CONFIG` to the path of a JSON file such as this one.

```json
{
  "android": {
    "appium:app": "/path/to/your/android/app.apk",
    "appium:deviceName": "Android Device",
    "appium:platformVersion": "11.0",
    "appium:automationName": "UiAutomator2",
    "appium:udid": "your-device-udid"
  },
  "ios": {
    "appium:app": "/path/to/your/ios/app.ipa",
    "appium:deviceName": "iPhone 15 Pro",
    "appium:platformVersion": "17.0",
    "appium:automationName": "XCUITest",
    "appium:udid": "your-device-udid"
  },
  "general": {
    "platformName": "mac",
    "appium:automationName": "mac2",
    "appium:bundleId": "com.apple.Safari"
  }
}
```

Set the `CAPABILITIES_CONFIG` environment variable to point to your configuration file.

### Embedded session capability policy

For embedded Android and iOS sessions, each platform section of `CAPABILITIES_CONFIG` can define two optional lists in `$toolInput`. Both default to empty. Unlisted capabilities follow the usual merge rules, so a caller can override an ordinary preset. A key in `reject` fails embedded session creation if the caller supplies it. A key in `ignore` drops the caller’s value and keeps the operator’s preset, or uses the normal default if no preset exists.

```json
{
  "android": {
    "appium:adbListenAllNetwork": false,
    "$toolInput": {
      "ignore": ["appium:adbListenAllNetwork", "appium:remoteAdbHost"],
      "reject": ["appium:systemPort"]
    }
  }
}
```

Rules cover prefixed, unprefixed, and grouped (`appium:options`) tool input. A name may appear in only one list. Place `$toolInput` under `android` or `ios`; placing it at the root or under `general` fails session creation. When either list contains a rule, the embedded policy requires a supplied `appium:options` to be an object so it can check the grouped names. With empty lists, the driver handles validation. Remote sessions omit the policy and forward tool capabilities normally. Embedded sessions fail if an explicitly configured file cannot be read or parsed.

### Platform names and "general" mode

For `appium_session_management` with `action=create`, `platform` accepts only `ios`, `android`
or `general`. Use `ios` or `android` for the corresponding platform defaults. For local
sessions, match the device selected with `select_device`.

For other drivers, set `platform` to `general` and supply `remoteServerUrl`. Put the actual
W3C `platformName` in the JSON string passed as `capabilities`. For example, to launch
Safari on a Mac running an Appium server with the Mac2 driver, use

```json
{
  "action": "create",
  "platform": "general",
  "remoteServerUrl": "http://127.0.0.1:4723",
  "capabilities": "{\"platformName\":\"mac\",\"appium:automationName\":\"mac2\",\"appium:bundleId\":\"com.apple.Safari\"}"
}
```

The `general` section of `CAPABILITIES_CONFIG` can supply shared capabilities. Passing
`"platform": "mac"` directly fails MCP input validation.

## Multi-session and `sessionId`

The process keeps one **active** Appium session; tools use it when **`sessionId` is omitted**. If a tool call does not include a `sessionId`, it will target the active session instead of a specific one. If more than one session exists (see **`appium_session_management`** with **`action=list`**), pass **`sessionId` on every tool call** that must target a specific session. Do not assume the active session is stable if other clients or flows can create, select, or delete sessions.

## Session persistence

Set `APPIUM_MCP_PERSIST_REMOTE_SESSIONS_PATH` to a directory to persist remote sessions created
or attached through MCP. Relative paths resolve from the server working directory. Records can
contain credentials and capabilities. Restrict access to that directory.

When a tool requests a missing session by ID, the server checks the saved URL against the
current policy, reconnects and verifies that the session is still live. The record retains the
original ownership. Embedded sessions cannot be recovered this way.

## Client disconnect

By default, disconnecting a client triggers cleanup of **all MCP-owned sessions** on that
server. Attached sessions remain running on the remote server. A proxy reconnect can trigger
cleanup even if the user intends to keep working.

Set `APPIUM_MCP_ON_CLIENT_DISCONNECT=skip` to keep sessions across disconnects while the
server is running. Arrange explicit cleanup for owned sessions to avoid leaving drivers running.

## Remote Appium, CI, and device farms

For **grids, cloud labs, or CI**, prefer **`remoteServerUrl`** plus explicit **`capabilities`** on **`appium_session_management`** (**`action=create`**)—for example **`appium:udid`**, app path or id, platform version—rather than depending on local discovery. **`select_device`** is geared toward **local** ADB / simulator picking; use it as a **dev convenience**, not the main path for allocated remote devices.
