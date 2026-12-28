import {deleteDriverSession} from '../drivers/adapter.js';
import {registerPlatform, identifyDriver} from '../drivers/identity.js';
import {log} from '../logger.js';
import {removePersistedSession, writePersistedSession} from '../persistence.js';
import {clearActiveSession, getSessionId, getSessionInfo, ownedSessions, putSession, removeSession} from './store.js';
import type {DriverInstance, SessionCapabilities, SessionOwnership, SessionMetadata} from './types.js';

export async function setSession(
  driver: DriverInstance,
  id: string | null,
  capabilities: SessionCapabilities = {},
  ownership: SessionOwnership = 'owned',
  remoteServerUrl?: string,
): Promise<void> {
  if (!id) {
    clearActiveSession();
    return;
  }

  // `getAppiumSessionCapabilities()` may return metadata fields without the
  // `appium:` prefix, so accept both namespaced and non-namespaced variants.
  const metadata: SessionMetadata = {
    platform: (capabilities.platformName as string | undefined) ?? null,
    automationName:
      (capabilities['appium:automationName'] as string | undefined) ??
      (capabilities.automationName as string | undefined) ??
      null,
    deviceName:
      (capabilities['appium:deviceName'] as string | undefined) ??
      (capabilities.deviceName as string | undefined) ??
      null,
    capabilities,
  };

  if (remoteServerUrl) {
    identifyDriver(driver, 'remote');
  }
  registerPlatform(driver, metadata.platform);
  putSession({
    driver,
    sessionId: id,
    currentContext: 'NATIVE_APP',
    isDeletingSession: false,
    ownership,
    metadata,
    remoteServerUrl,
  });

  if (remoteServerUrl) {
    await writePersistedSession({
      sessionId: id,
      remoteServerUrl,
      capabilities,
      platform: metadata.platform,
      automationName: metadata.automationName,
      deviceName: metadata.deviceName,
      ownership,
    });
  }
}

/**
 * Remove an attached session from the in-memory MCP session registry without
 * calling `deleteSession()` on the remote Appium server.
 *
 * @param sessionId - Optional session id to detach. Defaults to the active session.
 * @throws {Error} If there is no target session, the session is missing, or
 *   the session is owned by MCP Appium.
 */
export function detachSession(sessionId?: string): Promise<void> {
  const id = sessionId ?? getSessionId();
  if (!id) {
    throw new Error('No active session to detach.');
  }

  const session = getSessionInfo(id);
  if (!session) {
    throw new Error(`Session ${id} not found.`);
  }

  if (session.ownership !== 'attached') {
    throw new Error(`Session ${id} is owned by MCP Appium. Use action=delete to remove it.`);
  }

  removeSession(session);
  log.info(`Session ${id} detached successfully.`);
  return removePersistedSession(id);
}

export async function safeDeleteSession(sessionId?: string): Promise<boolean> {
  const id = sessionId ?? getSessionId();

  if (!id) {
    log.info('No active session to delete.');
    return false;
  }

  const session = getSessionInfo(id);

  // Check if there's no session to delete
  if (!session) {
    log.info(`Session ${id} not found.`);
    return false;
  }

  // Check if deletion is already in progress
  if (session.isDeletingSession) {
    log.info(`Session ${id} deletion already in progress, skipping...`);
    return false;
  }

  // Set lock
  session.isDeletingSession = true;

  try {
    log.info(`Deleting session ${id}`);
    await deleteDriverSession(session.driver);

    // Attach may have replaced this entry while deletion was pending.
    if (removeSession(session)) {
      await removePersistedSession(id);
    }

    log.info(`Session ${id} deleted successfully.`);
    return true;
  } catch (error) {
    log.error('Error deleting session:', error);
    throw error;
  } finally {
    session.isDeletingSession = false;
  }
}

export async function safeDeleteAllSessions(): Promise<number> {
  let deletedCount = 0;
  const owned = ownedSessions();

  for (const session of owned) {
    const {sessionId} = session;
    if (getSessionInfo(sessionId) !== session) {
      continue;
    }
    try {
      const deleted = await safeDeleteSession(sessionId);
      if (deleted) {
        deletedCount += 1;
      }
    } catch (error) {
      log.error(`Error deleting session ${sessionId}:`, error);
    }
  }

  return deletedCount;
}
