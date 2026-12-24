# Connect to a remote Appium server

Use this path when an Appium server already manages the driver, even on the same
machine. [Configure your MCP client](setup.md) with Node.js and npm. Skip local
device discovery. Use a [trusted server](security.md#remote-server-security-and-trust-model)
and replace the URL and identifiers below with your own.

## Create a session

Pass these arguments to `appium_session_management`. Use an absolute URL
reachable from the MCP host. Use the capabilities required by your provider.

```json
{
  "action": "create",
  "remoteServerUrl": "http://127.0.0.1:4723",
  "platform": "android",
  "capabilities": "{\"appium:automationName\":\"UiAutomator2\",\"appium:udid\":\"<device serial>\"}"
}
```

For iOS, use `ios` and `XCUITest`. For other drivers, see [general mode](sessions.md#platform-names-and-general-mode).

## Attach to an existing session

If another process owns the session, get its ID from that process and call
`appium_session_management` with the following arguments.

```json
{
  "action": "attach",
  "remoteServerUrl": "http://127.0.0.1:4723",
  "sessionId": "<session ID>"
}
```

## Verify and finish

Call `appium_session_management` with `{"action":"list"}`. Check the ID and ownership.
Pass that ID to `appium_get_window_size` in the default catalog or
[inspect the native screen](experimental-agent-ui.md#local-and-remote-sessions) in agent mode.

| How you connected | Finish with `appium_session_management` | Result |
| --- | --- | --- |
| Created | `{"action":"delete","sessionId":"<session ID>"}` | Stops the session |
| Attached | `{"action":"detach","sessionId":"<session ID>"}` | Leaves the session running for its owner |

On a shared server, review [disconnect cleanup](sessions.md#client-disconnect) first.
