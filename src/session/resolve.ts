import type {Client} from 'webdriver';

import log from '../logger.js';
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
  const request = rehydrateAttachedSession(sessionId).finally(() => pending.delete(sessionId));
  pending.set(sessionId, request);
  return request;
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
      try {
        await (client as Client).getTimeouts();
      } catch (verifyErr) {
        log.warn(
          `Persisted session ${entry.sessionId} failed liveness check (${toolErrorMessage(verifyErr)}); pruning.`,
        );
        await removePersistedSession(entry.sessionId);
        continue;
      }
      const seedCaps: SessionCapabilities = {...(entry.capabilities ?? {})};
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
      log.warn(`Persisted session ${entry.sessionId} no longer attachable (${toolErrorMessage(err)}); pruning.`);
      await removePersistedSession(entry.sessionId);
    }
  }
  return null;
}
