import {sessionCommandSucceeded} from '../drivers/remote/errors.js';
import {log} from '../logger.js';
import {readPersistedSession, type PersistedSession, removePersistedSession} from '../persistence.js';
import * as sessions from '../session-store.js';
import {toolErrorMessage} from '../utils/sensitive.js';
import {attachToRemoteSession, validateRemoteServerUrl} from '../utils/url.js';

export async function resolveSessionDriver(sessionId?: string): Promise<sessions.DriverInstance | null> {
  const driver = sessions.getDriver(sessionId);
  if (driver || !sessionId) {
    return driver;
  }
  await sessions.restoreSessionOnce(sessionId, (isCurrent) => rehydrateSession(sessionId, isCurrent));
  // A later attach or detach may have superseded the restored driver during persistence.
  return sessions.getDriver(sessionId);
}

async function rehydrateSession(sessionId: string, isCurrent: () => boolean): Promise<void> {
  const entry = await readPersistedSession(sessionId);
  if (!entry || !isCurrent()) {
    return;
  }
  try {
    validateRemoteServerUrl(entry.remoteServerUrl, process.env.REMOTE_SERVER_URL_ALLOW_REGEX);
  } catch (err) {
    log.warn(`Persisted session ${sessionId} has a disallowed remoteServerUrl (${toolErrorMessage(err)}); skipping.`);
    return;
  }

  try {
    const client = await attachToRemoteSession(entry);
    if (!isCurrent()) {
      return;
    }
    // Attaching alone does not verify liveness. An explicit attach may win
    // while the probe is pending, even if the old session has expired.
    const alive = await sessionCommandSucceeded(() => client.getTimeouts());
    if (!isCurrent()) {
      return;
    }
    if (!alive) {
      log.warn(`Persisted session ${sessionId} expired; pruning.`);
      await removePersistedSession(sessionId);
      return;
    }
    await sessions.setSession(client, sessionId, restoreCapabilities(entry), entry.ownership, entry.remoteServerUrl);
    if (sessions.getDriver(sessionId) === client) {
      log.info(`Rehydrated session ${sessionId} from persisted store.`);
    }
  } catch (err) {
    if (isCurrent()) {
      log.warn(`Persisted session ${sessionId} could not be restored (${toolErrorMessage(err)}); keeping for retry.`);
    }
  }
}

function restoreCapabilities(entry: PersistedSession): sessions.SessionCapabilities {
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
