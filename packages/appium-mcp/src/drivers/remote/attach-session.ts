import type {Client} from 'webdriver';

import type {SessionCapabilities} from '../../session/types.js';
import {attachToRemoteSession, getPortFromUrl, validateRemoteServerUrl} from '../../utils/url.js';

/**
 * Normalize capability payloads returned by Appium/WebdriverIO into a flat
 * capability record.
 *
 * @param value - Raw response payload from session capability APIs.
 * @returns A capability record when one can be derived, otherwise `undefined`.
 */
function readCapabilities(value: unknown): SessionCapabilities | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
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

export interface AttachRequest {
  remoteServerUrl: string;
  sessionId: string;
  capabilities?: Record<string, any>;
}

export async function connectToSession(args: AttachRequest) {
  validateRemoteServerUrl(args.remoteServerUrl, process.env.REMOTE_SERVER_URL_ALLOW_REGEX);

  // Fetch capabilities from the server BEFORE creating the WebDriver client.
  // This ensures WebDriver.attachToSession receives platformName so that
  // sessionEnvironmentDetector configures isMobile / isAndroid / isIOS
  // correctly. Prefer the W3C Appium extension endpoint and only fall back to
  // the deprecated GET /session/:id endpoint when it fails or returns no usable
  // capabilities. Caller-provided capabilities take the lowest priority.
  let serverCapabilities = await fetchCapabilitiesFromServer(
    args.remoteServerUrl,
    args.sessionId,
    'appium/capabilities',
  );
  if (!serverCapabilities || Object.keys(serverCapabilities).length === 0) {
    const legacyCapabilities = await fetchCapabilitiesFromServer(args.remoteServerUrl, args.sessionId);
    if (legacyCapabilities !== undefined) {
      serverCapabilities = legacyCapabilities;
    }
  }

  if (serverCapabilities === undefined) {
    return null;
  }
  const sources = [serverCapabilities, args.capabilities];
  const capabilities: SessionCapabilities = Object.assign({}, args.capabilities ?? {}, serverCapabilities);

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

  return {client, capabilities};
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
