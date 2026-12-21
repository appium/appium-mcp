# HTTP and remote server security

[Documentation](README.md) · [Quick start](getting-started.md#installation)

HTTP transport settings govern incoming MCP connections. The remote server policy governs outgoing WebDriver connections. Configure each independently.

[HTTP transport security](#http-transport-security) · [Remote server security and trust model](#remote-server-security-and-trust-model)

## HTTP transport security

The `--httpStream` transport rejects MCP requests containing an `Origin` header
by default and disables CORS. To allow a trusted browser client, set a
comma-separated list of exact origins before starting the server:

```sh
APPIUM_MCP_ALLOWED_ORIGINS='https://inspector.example.com,http://localhost:3000' appium-mcp --httpStream
```

Origins must use `http` or `https` and contain only `scheme://host[:port]`.
Paths (including a trailing slash), credentials, wildcards and `null` are not
accepted; invalid configuration fails startup. Matching is exact, including
scheme and port. Unlisted, empty and opaque (`null`) origins receive HTTP 403
on MCP requests, even with an existing session. Preflight responses only grant
CORS access to listed origins. Browser cookies are not enabled by this setting.

The allowlist is captured when the server is constructed. It applies to both
the CLI and `createAppiumMcpServer`; the raw `httpStream.cors` option cannot
override it. Unset or empty configuration grants no browser access.

Clients that omit `Origin`, and stdio clients, continue to work. Origin validation
is not client authentication: non-browser clients can omit or forge this header.
Keep the HTTP listener on loopback; deployments exposed to other machines need
authentication and network access controls.

## Remote server security and trust model

Appium MCP is designed to run as a local, single-user MCP server or as part of a trusted CI job. It is not intended to be exposed as a shared service to untrusted MCP clients.

The `remoteServerUrl` argument is intentionally configurable because Appium MCP acts as an Appium/WebDriver client and may need to connect to local, remote, private-network, or CI-hosted Appium servers.

Only allow trusted users and trusted workflow configuration to control `remoteServerUrl`. In particular:

* Do not expose the MCP tool surface directly to untrusted users.
* In CI, do not construct `remoteServerUrl` from untrusted pull request content, repository data, prompts, or other externally controlled input.
* Keep remote server URLs in trusted MCP or CI configuration where possible.
* Use `REMOTE_SERVER_URL_ALLOW_REGEX` to restrict the supplied Appium server URLs. Trust the permitted servers and their responses as described below.

When `REMOTE_SERVER_URL_ALLOW_REGEX` is not set, Appium MCP accepts any syntactically valid HTTP or HTTPS destination. Remote server URLs must not contain a query string or fragment. The variable is a regular-expression check against the complete `remoteServerUrl` value and can only narrow the HTTP(S) destinations accepted by the built-in validation.

Capability discovery for attached sessions does not follow HTTP redirects. This keeps a permitted endpoint from redirecting the initial metadata request to a destination outside the configured URL policy.

`REMOTE_SERVER_URL_ALLOW_REGEX` validates the supplied server URL only. Subsequent
destinations selected by HTTP redirects, Appium direct-connect metadata, or a
WebDriver BiDi `webSocketUrl` are handled by the WebDriver client library and are
not checked against this regex. Intercepting or modifying the client library's
internal transport is outside appium-mcp's scope. Operators must therefore trust
the permitted Appium servers and their responses. Set
`REMOTE_SERVER_ENABLE_DIRECT_CONNECT=false` to disable direct connect through the
client's public option; this does not disable HTTP redirects or BiDi connections.
Deployments that need to restrict all outbound destinations should enforce that
policy through network egress controls.

If a remote URL contains credentials, Appium MCP redacts its userinfo from logs and error responses. Opt-in persisted-session files may still contain credentials and sensitive capabilities because they are needed for reattachment; those files are created with owner-only (`0600`) permissions, and permissions on existing regular session files are repaired when read. Use a dedicated persistence directory owned by the MCP process.

For example, to permit only a specific Appium server:

```bash
REMOTE_SERVER_URL_ALLOW_REGEX='^https://appium\.example\.com:4723(?:/wd/hub)?/?$'
```

To permit Appium servers under a controlled internal domain:

```bash
REMOTE_SERVER_URL_ALLOW_REGEX='^https://[a-z0-9-]+\.appium\.example\.internal(?::[0-9]+)?(?:/.*)?$'
```

Treat this setting as an additional deployment safeguard. Network-level controls, CI isolation, and trusted MCP client configuration should remain the primary security boundaries.
