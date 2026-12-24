import {sessionCommandSucceeded} from '../drivers/remote/errors.js';
import {log} from '../logger.js';
import {readAllPersistedSessions, removePersistedSession} from '../persistence.js';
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
  const request = rehydrateAttachedSession(sessionId);
  pending.set(sessionId, request);
  try {
    return await request;
  } finally {
    pending.delete(sessionId);
  }
}

async function rehydrateAttachedSession(sessionId: string): Promise<DriverInstance | null> {
  const persisted = await readAllPersistedSessions();
  if (persisted.length === 0) {
    return null;
  }
  const candidates = persisted.filter((p) => p.sessionId === sessionId);
  for (const entry of candidates) {
    try {
      validateRemoteServerUrl(entry.remoteServerUrl, process.env.REMOTE_SERVER_URL_ALLOW_REGEX);
    } catch (err) {
      log.warn(
        `Persisted session ${entry.sessionId} has a disallowed remoteServerUrl (${toolErrorMessage(err)}); skipping.`,
      );
      continue;
    }

    try {
      const client = await attachToRemoteSession({
        remoteServerUrl: entry.remoteServerUrl,
        sessionId: entry.sessionId,
        capabilities: entry.capabilities,
      });
      // attachToSession does not verify liveness on the remote server. Issue
      // a cheap call to confirm the session is still valid before adopting it.
      if (!(await sessionCommandSucceeded(() => client.getTimeouts()))) {
        const replacement = getDriver(sessionId);
        if (replacement) {
          return replacement;
        }
        log.warn(`Persisted session ${entry.sessionId} expired; pruning.`);
        await removePersistedSession(entry.sessionId);
        continue;
      }
      const seedCaps: SessionCapabilities = {...entry.capabilities};
      if (entry.platform) {
        seedCaps.platformName = entry.platform;
      }
      if (entry.automationName) {
        seedCaps['appium:automationName'] = entry.automationName;
      }
      if (entry.deviceName) {
        seedCaps['appium:deviceName'] = entry.deviceName;
      }
      const existing = getDriver(sessionId);
      if (existing) {
        return existing;
      }
      await setSession(client, entry.sessionId, seedCaps, entry.ownership, entry.remoteServerUrl);
      log.info(`Rehydrated attached session ${entry.sessionId} from persisted store.`);
      return client;
    } catch (err) {
      // An explicit attach may have won the race while the old client was being verified.
      const replacement = getDriver(sessionId);
      if (replacement) {
        return replacement;
      }
      log.warn(
        `Persisted session ${entry.sessionId} could not be restored (${toolErrorMessage(err)}); keeping for retry.`,
      );
    }
  }
  return null;
}
