import {type Client} from 'webdriver';

import {readAllPersistedSessions} from '../../persistence.js';
import {
  getSessionOwnership,
  listSessions,
  setSession,
  type SessionCapabilities,
  type SessionOwnership,
} from '../../session-store.js';
import {redactUrlCredentials} from '../../utils/sensitive.js';
import {attachToRemoteSession, getPortFromUrl, validateRemoteServerUrl} from '../../utils/url.js';
import {errorResult, textResult, toolErrorMessage} from '../tool-response.js';

/**
 * Normalize capability payloads returned by Appium/WebdriverIO into a flat
 * capability record.
 *
 * @param value - Raw response payload from session capability APIs.
 * @returns A capability record when one can be derived, otherwise `undefined`.
 */
function readCapabilities(value: unknown): SessionCapabilities | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const nested = record.capabilities ?? record.caps;

  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    return nested as SessionCapabilities;
  }

  return record as SessionCapabilities;
}

const METADATA_FIELDS = [
  ['platformName', 'appium:platformName', 'platformName'],
  ['automationName', 'appium:automationName', 'appium:automationName'],
  ['deviceName', 'appium:deviceName', 'appium:deviceName'],
] as const;

/**
 * Attach MCP Appium to an existing remote Appium session without taking
 * ownership of the underlying session lifecycle.
 *
 * Session capabilities are fetched from the server before creating the
 * WebDriver client so that WebDriver.attachToSession receives the full
 * capability set (including platformName) and sessionEnvironmentDetector can
 * correctly configure isMobile / isAndroid / isIOS on the client instance.
 *
 * @param args - Remote server location, target session id, and optional
 *   capability overrides.
 * @returns A tool response describing whether the attachment succeeded.
 */
export async function attachSessionAction(args: {
  remoteServerUrl: string;
  sessionId: string;
  capabilities?: Record<string, any>;
}): Promise<any> {
  try {
    const existingOwnership = getSessionOwnership(args.sessionId);
    if (existingOwnership === 'owned') {
      return errorResult(
        `Session ${args.sessionId} is already managed by MCP Appium as an owned session. Use action=select to activate it.`,
      );
    }

    validateRemoteServerUrl(args.remoteServerUrl, process.env.REMOTE_SERVER_URL_ALLOW_REGEX);

    // Fetch capabilities from the server BEFORE creating the WebDriver client.
    // This ensures WebDriver.attachToSession receives platformName so that
    // sessionEnvironmentDetector configures isMobile / isAndroid / isIOS
    // correctly. Caller-provided capabilities take the lowest priority; the W3C
    // Appium extension endpoint wins.
    const [sessionCapabilities, deprecatedSessionCapabilities] = await Promise.all([
      fetchCapabilitiesFromServer(args.remoteServerUrl, args.sessionId, 'appium/session_capabilities'),
      fetchCapabilitiesFromServer(args.remoteServerUrl, args.sessionId),
    ]);

    if (sessionCapabilities === undefined && deprecatedSessionCapabilities === undefined) {
      return errorResult(
        `Failed to fetch capabilities for session ${args.sessionId} from ${redactUrlCredentials(args.remoteServerUrl)}. ` +
          `The server may be unreachable or the session may no longer exist.`,
      );
    }

    const sources = [sessionCapabilities, deprecatedSessionCapabilities, args.capabilities];
    const capabilities: SessionCapabilities = Object.assign(
      {},
      args.capabilities ?? {},
      deprecatedSessionCapabilities ?? {},
      sessionCapabilities ?? {},
    );

    const client: Client = await attachToRemoteSession({
      remoteServerUrl: args.remoteServerUrl,
      sessionId: args.sessionId,
      capabilities,
    });

    // Normalize metadata fields into their canonical prefixed forms for
    // local session tracking.
    for (const [plainKey, prefixedKey, targetKey] of METADATA_FIELDS) {
      const source = sources.find(
        (candidate) => candidate?.[plainKey] !== undefined || candidate?.[prefixedKey] !== undefined,
      );
      const value = source?.[plainKey] ?? source?.[prefixedKey];
      delete capabilities[plainKey];
      delete capabilities[prefixedKey];
      if (value !== undefined) {
        capabilities[targetKey] = value;
      }
    }

    // A different Appium server can issue the same session ID. Only transfer
    // disconnect cleanup ownership when the server and base path also match.
    let desiredOwnership: SessionOwnership = 'attached';
    try {
      const persisted = await readAllPersistedSessions();
      const prior = persisted.find((p) => p.sessionId === args.sessionId);
      if (
        prior?.ownership === 'owned' &&
        new URL(prior.remoteServerUrl).href.replace(/\/$/, '') === new URL(args.remoteServerUrl).href.replace(/\/$/, '')
      ) {
        desiredOwnership = 'owned';
      }
    } catch {
      // ignore — falling back to 'attached' is safe
    }
    // Replace an existing attachment only after the new client is ready. Detaching
    // first would lose a working session on failure and race the persisted write.
    await setSession(client, args.sessionId, capabilities, desiredOwnership, args.remoteServerUrl);

    return textResult(`Attached to existing session ${args.sessionId}. Active sessions: ${listSessions().length}`);
  } catch (err: unknown) {
    return errorResult(`Failed to attach session ${args.sessionId}. ${toolErrorMessage(err)}`);
  }
}

/**
 * Fetch session capabilities from the Appium server via a plain HTTP request.
 *
 * Making this request before WebDriver.attachToSession avoids the ordering
 * problem where the client is created before platformName is known.
 *
 * @param remoteServerUrl - Base URL of the Appium server.
 * @param sessionId - ID of the existing session to query.
 * @param endpoint - Optional sub-path after `/session/{id}/`.
 * @returns Parsed capabilities, or `undefined` when the request fails or the
 *   endpoint is not supported by the server.
 */
async function fetchCapabilitiesFromServer(
  remoteServerUrl: string,
  sessionId: string,
  endpoint?: string,
): Promise<SessionCapabilities | undefined> {
  try {
    const url = new URL(remoteServerUrl);
    const port = getPortFromUrl(url);
    const basePath = url.pathname.replace(/\/$/, '');
    const path = `${basePath}/session/${encodeURIComponent(sessionId)}${endpoint ? '/' + endpoint : ''}`;
    const requestUrl = `${url.protocol}//${url.hostname}:${port}${path}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (url.username && url.password) {
      const credentials = Buffer.from(
        `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`,
      ).toString('base64');
      headers.Authorization = `Basic ${credentials}`;
    }

    const response = await fetch(requestUrl, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return undefined;
    }

    const json = (await response.json()) as {value?: unknown};
    return readCapabilities(json.value);
  } catch {
    return undefined;
  }
}
