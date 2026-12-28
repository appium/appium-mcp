import type {
  SessionInfo,
  NullableDriverInstance,
  DriverInstance,
  SessionOwnership,
  SessionCapabilities,
} from './types.js';

/**
 * In-memory store for active Appium sessions and their associated drivers.
 */
const sessions = new Map<string, SessionInfo>();
const restoring = new Map<string, Promise<void>>();

/**
 * The ID of the currently active session, or `null` if no session is active.
 */
let activeSessionId: string | null = null;

export function getDriver(sessionId?: string): NullableDriverInstance {
  return getSessionInfo(sessionId)?.driver ?? null;
}

export function getSessionId() {
  return activeSessionId;
}

export function listSessions(): Array<{
  sessionId: string;
  currentContext: string | null;
  isActive: boolean;
  ownership: SessionOwnership;
  platform: string | null;
  automationName: string | null;
  deviceName: string | null;
  capabilities: SessionCapabilities;
}> {
  return Array.from(sessions.values()).map((session) => ({
    sessionId: session.sessionId,
    currentContext: session.currentContext,
    isActive: session.sessionId === activeSessionId,
    ownership: session.ownership,
    platform: session.metadata.platform,
    automationName: session.metadata.automationName,
    deviceName: session.metadata.deviceName,
    capabilities: session.metadata.capabilities,
  }));
}

/**
 * Return the ownership mode for a session.
 *
 * Owned sessions were created by MCP Appium and should be deleted through MCP.
 * Attached sessions were adopted from an external Appium server and can be
 * detached without deleting the remote session.
 *
 * @param sessionId - Optional session id to inspect. Defaults to the active session.
 * @returns The session ownership mode, or `null` when the session is missing.
 */
export function getSessionOwnership(sessionId?: string): SessionOwnership | null {
  return getSessionInfo(sessionId)?.ownership ?? null;
}

export function setActiveSession(sessionId: string): boolean {
  if (!sessions.has(sessionId)) {
    return false;
  }
  activeSessionId = sessionId;
  return true;
}

export function setCurrentContext(context: string, sessionId?: string, expectedDriver?: DriverInstance): boolean {
  const id = sessionId ?? activeSessionId;
  if (!id) {
    return false;
  }

  const session = sessions.get(id);
  if (!session || (expectedDriver && session.driver !== expectedDriver)) {
    return false;
  }

  session.currentContext = context;
  return true;
}

export function getSessionInfo(sessionId?: string): SessionInfo | null {
  const id = sessionId ?? activeSessionId;
  if (!id) {
    return null;
  }
  return sessions.get(id) ?? null;
}

export function getCurrentContext(sessionId?: string): string | null {
  return getSessionInfo(sessionId)?.currentContext ?? null;
}

export function isDeletingSessionInProgress(sessionId?: string) {
  return getSessionInfo(sessionId)?.isDeletingSession ?? false;
}

export function hasActiveSession(): boolean {
  if (!activeSessionId) {
    return false;
  }
  const session = sessions.get(activeSessionId);
  return !!session && !session.isDeletingSession;
}

export function putSession(session: SessionInfo) {
  // A pending probe must stay superseded even if this attachment is detached
  // before the probe completes.
  restoring.delete(session.sessionId);
  sessions.set(session.sessionId, session);
  activeSessionId = session.sessionId;
}

export async function restoreSessionOnce(
  id: string,
  restore: (isCurrent: () => boolean) => Promise<void>,
): Promise<void> {
  const existing = restoring.get(id);
  if (existing) {
    return existing;
  }
  let promise: Promise<void>;
  const isCurrent = () => restoring.get(id) === promise;
  promise = restore(isCurrent);
  restoring.set(id, promise);
  try {
    await promise;
  } finally {
    if (isCurrent()) {
      restoring.delete(id);
    }
  }
}

export function clearActiveSession() {
  activeSessionId = null;
}

export function ownedSessions() {
  return Array.from(sessions.values()).filter((session) => session.ownership === 'owned');
}

export function removeSession(session: SessionInfo): boolean {
  const id = session.sessionId;
  if (sessions.get(id) !== session) {
    return false;
  }
  sessions.delete(id);
  if (activeSessionId === id) {
    activeSessionId = sessions.keys().next().value ?? null;
  }
  return true;
}
