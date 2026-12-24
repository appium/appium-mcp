import {sessionCommandSucceeded} from '../drivers/remote/errors.js';
import {log} from '../logger.js';
import {readPersistedSession, type PersistedSession, removePersistedSession} from '../persistence.js';
import {getDriver, setSession, type DriverInstance, type SessionCapabilities} from '../session-store.js';
import {toolErrorMessage} from '../utils/sensitive.js';
import {attachToRemoteSession, validateRemoteServerUrl} from '../utils/url.js';

const pending = new Map<string, Promise<DriverInstance | null>>();

export async function resolveSessionDriver(sessionId?: string): Promise<DriverInstance | null> {
  const driver = getDriver(sessionId);
  if (driver || !sessionId) {
    return driver;
  }
  const existing = pending.get(sessionId);
  if (existing) {
    return existing;
  }
  const request = rehydrateSession(sessionId);
  pending.set(sessionId, request);
  try {
    return await request;
  } finally {
    pending.delete(sessionId);
  }
}

async function rehydrateSession(sessionId: string): Promise<DriverInstance | null> {
  const entry = await readPersistedSession(sessionId);
  if (!entry) {
    return null;
  }
  try {
    validateRemoteServerUrl(entry.remoteServerUrl, process.env.REMOTE_SERVER_URL_ALLOW_REGEX);
  } catch (err) {
    log.warn(`Persisted session ${sessionId} has a disallowed remoteServerUrl (${toolErrorMessage(err)}); skipping.`);
    return null;
  }

  try {
    const client = await attachToRemoteSession(entry);
    // Attaching alone does not verify liveness. An explicit attach may win
    // while the probe is pending, even if the old session has expired.
    const alive = await sessionCommandSucceeded(() => client.getTimeouts());
    const replacement = getDriver(sessionId);
    if (replacement) {
      return replacement;
    }
    if (!alive) {
      log.warn(`Persisted session ${sessionId} expired; pruning.`);
      await removePersistedSession(sessionId);
      return null;
    }
    await setSession(client, sessionId, restoreCapabilities(entry), entry.ownership, entry.remoteServerUrl);
    log.info(`Rehydrated session ${sessionId} from persisted store.`);
    return client;
  } catch (err) {
    const replacement = getDriver(sessionId);
    if (replacement) {
      return replacement;
    }
    log.warn(`Persisted session ${sessionId} could not be restored (${toolErrorMessage(err)}); keeping for retry.`);
    return null;
  }
}

function restoreCapabilities(entry: PersistedSession): SessionCapabilities {
  const caps = {...entry.capabilities};
  if (entry.platform) {
    caps.platformName = entry.platform;
  }
  if (entry.automationName) {
    caps['appium:automationName'] = entry.automationName;
  }
  if (entry.deviceName) {
    caps['appium:deviceName'] = entry.deviceName;
  }
  return caps;
}
