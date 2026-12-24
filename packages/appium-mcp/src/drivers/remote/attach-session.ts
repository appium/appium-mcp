import type {SessionCapabilities} from '../../session/types.js';
import {attachToRemoteSession, getPortFromUrl, validateRemoteServerUrl} from '../../utils/url.js';

function isCapabilityRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length > 0;
}

function readCapabilities(value: unknown): SessionCapabilities | undefined {
  if (!isCapabilityRecord(value)) {
    return undefined;
  }

  // A malformed wrapper must trigger fallback, not be treated as flat capabilities.
  for (const key of ['capabilities', 'caps']) {
    if (Object.hasOwn(value, key)) {
      const nested = value[key];
      return isCapabilityRecord(nested) ? nested : undefined;
    }
  }
  return value;
}

const METADATA_FIELDS = [
  ['platformName', 'appium:platformName', 'platformName'],
  ['automationName', 'appium:automationName', 'appium:automationName'],
  ['deviceName', 'appium:deviceName', 'appium:deviceName'],
] as const;

function mergeCapabilities(server: SessionCapabilities, defaults?: SessionCapabilities): SessionCapabilities {
  const capabilities = {...defaults, ...server};
  // Resolve aliases by source so a caller's prefixed key cannot override a plain server key.
  for (const [plainKey, prefixedKey, targetKey] of METADATA_FIELDS) {
    const source = server[plainKey] !== undefined || server[prefixedKey] !== undefined ? server : defaults;
    const value = source?.[plainKey] ?? source?.[prefixedKey];
    delete capabilities[plainKey];
    delete capabilities[prefixedKey];
    if (value !== undefined) {
      capabilities[targetKey] = value;
    }
  }

  return capabilities;
}

export interface AttachRequest {
  remoteServerUrl: string;
  sessionId: string;
  capabilities?: SessionCapabilities;
}

export async function connectToSession({remoteServerUrl, sessionId, capabilities: defaults}: AttachRequest) {
  validateRemoteServerUrl(remoteServerUrl, process.env.REMOTE_SERVER_URL_ALLOW_REGEX);

  const server =
    (await fetchCapabilitiesFromServer(remoteServerUrl, sessionId, 'appium/capabilities')) ??
    (await fetchCapabilitiesFromServer(remoteServerUrl, sessionId));
  if (!server) {
    return null;
  }

  // WebDriver detects the platform once, during attachment.
  const capabilities = mergeCapabilities(server, defaults);
  const client = await attachToRemoteSession({remoteServerUrl, sessionId, capabilities});
  return {client, capabilities};
}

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
