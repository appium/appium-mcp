export type {
  DriverInstance,
  NullableDriverInstance,
  SessionCapabilities,
  SessionInfo,
  SessionOwnership,
} from './session/types.js';
export {
  getDriver,
  restoreSessionOnce,
  getSessionId,
  getSessionInfo,
  getSessionOwnership,
  listSessions,
  setActiveSession,
  setCurrentContext,
  getCurrentContext,
  hasActiveSession,
  isDeletingSessionInProgress,
} from './session/store.js';
export {safeDeleteAllSessions, safeDeleteSession, detachSession, setSession} from './session/manager.js';
export {
  getPlatformName,
  isRemoteDriverSession,
  isAndroidUiautomator2DriverSession,
  isXCUITestDriverSession,
  PLATFORM,
} from './drivers/identity.js';
