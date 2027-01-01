# Secrets, HTTP and remote server security

[Documentation](README.md) · [Quick start](getting-started.md#installation)

HTTP transport settings govern incoming MCP connections. The remote server policy governs outgoing WebDriver connections. Configure each independently.

[Passwords and secrets](#type-passwords-without-showing-them-to-the-model) · [HTTP transport security](#http-transport-security) · [Remote server security and trust model](#remote-server-security-and-trust-model)

## Type passwords without showing them to the model

Text passed to a typing tool is part of the model's conversation. To keep a password out of it,
put the value in a dotenv file and set `APPIUM_MCP_SECRETS_FILE` to its path.

```dotenv
QA_PASSWORD="correct horse battery"
```

Put the value in double quotes, single quotes or backticks, whichever it does not contain.
A quote cannot be escaped with a backslash, and `\n` in double quotes becomes a line break.
An ambiguous value fails startup.

The server instructions list the available names, never the values. The model types a placeholder
as the entire text, for example with `appium_set_value`:

```json
{"elementUUID": "<element ID>", "text": "{{secret:QA_PASSWORD}}"}
```

The same placeholder works in `type` steps of `appium_agent_actions` and in `appium_agent_type`,
which accepts only non-secure iOS fields. Other tools treat it as ordinary text.
The server replaces it immediately before the driver command. If the value later appears in a tool
result or error, for example in a page source, it is shown as `[secret:QA_PASSWORD]`. The Appium
and WebdriverIO loggers in this process mask it too, in addition to any filters set by the host.

An unknown name, or a placeholder mixed with other text, is rejected before anything is typed.
Without `APPIUM_MCP_SECRETS_FILE`, a placeholder is ordinary text.

The file is read once, when the first server in the process is created. Later changes to it are
ignored until the process restarts. All servers in that process share its sessions and its logs, so
they also share the secrets: each of them can type the same placeholders and masks the same values.
Every client of that process must be trusted to use these credentials. Creating another server with
a different file, or with a different choice of using a file at all, fails. Use separate processes
and separate driver sessions for clients that need different credentials or permissions.

Keep these limits in mind:

* Screenshots and screen recordings are not masked.
* Masking recognizes WebDriverAgent-style JSON arrays with one string per character.
  A matching sequence becomes a single masked string in the array. Other ways of shortening,
  splitting or reformatting a value can prevent masking.
* Masking applies to string values in structured results. Object keys remain visible, so avoid
  using secrets as keys.
* Values need at least 6 characters and cannot be a plain word such as `password`. Masking them
  would also change unrelated numbers and element names.
* A filter of the Appium logger that matches a part of a value hides only that part in the logs.
* If the host later replaces the WebdriverIO masking patterns or removes the listeners of the
  Appium logger, secrets are no longer masked in logs until another server is created.
* `w3cActions: true` rejects secrets, because driver logs show each key separately.
* A remote Appium server receives the real value. It is asked to hide typed values in its own logs,
  but later page sources may still show them there.
* Restart the process after changing the file. Keep the file out of version control.

This protects against accidental disclosure. A model that controls the app can still type a secret
into the wrong field or read it from a screenshot. Use test accounts.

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
