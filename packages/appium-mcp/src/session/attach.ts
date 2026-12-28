import {type AttachRequest, connectToSession} from '../drivers/remote/attach-session.js';
import {readPersistedSession} from '../persistence.js';
import {getSessionInfo, setSession, type SessionOwnership} from '../session-store.js';

export type {AttachRequest};

export async function attachSession(args: AttachRequest) {
  const original = getSessionInfo(args.sessionId);
  if (original?.ownership === 'owned') {
    return 'owned';
  }
  const connected = await connectToSession(args);
  if (!connected) {
    return 'unavailable';
  }
  const {client, capabilities} = connected;
  // A different Appium server can issue the same session ID. Only transfer
  // disconnect cleanup ownership when the server and base path also match.
  let desiredOwnership: SessionOwnership = 'attached';
  try {
    const prior = await readPersistedSession(args.sessionId);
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
  const current = getSessionInfo(args.sessionId);
  if (current?.ownership === 'owned') {
    return 'owned';
  }
  if (current !== original) {
    throw new Error('Session changed during attachment. Check the current session before retrying.');
  }
  await setSession(client, args.sessionId, capabilities, desiredOwnership, args.remoteServerUrl);

  return 'attached';
}
