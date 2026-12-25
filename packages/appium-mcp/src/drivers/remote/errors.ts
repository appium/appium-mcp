// A client may resolve with a WebDriver error instead of rejecting. Ordinary
// commands can return arbitrary user data, so only inspect the top level here.
export async function checked<T>(operation: Promise<T>): Promise<T> {
  const result = await operation;
  throwIfRemoteError(result);
  return result;
}

interface WebDriverFailure {
  error?: unknown;
  message?: unknown;
  name?: unknown;
  value?: {error?: unknown};
}

function asFailure(payload: unknown): WebDriverFailure {
  return payload && typeof payload === 'object' ? (payload as WebDriverFailure) : {};
}

function throwIfRemoteError(payload: unknown): void {
  const {error, message} = asFailure(payload);
  if (typeof error === 'string') {
    const failure = new Error(typeof message === 'string' && message.length > 0 ? message : error);
    failure.name = error;
    throw failure;
  }
}

function isInvalidSessionId(failure: unknown): boolean {
  // The protocol code is authoritative. The WebDriver client may instead
  // expose that code as Error.name. Never infer it from status or prose.
  const {error, value, name} = asFailure(failure);
  return (error ?? value?.error ?? name) === 'invalid session id';
}

/** Return false only for confirmed expiration. Propagate every other failure. */
export async function sessionCommandSucceeded(operation: () => Promise<unknown>): Promise<boolean> {
  try {
    const result = await checked(operation());
    // Probes and DELETE may also return a complete W3C response envelope.
    throwIfRemoteError(asFailure(result).value);
    return true;
  } catch (err) {
    if (isInvalidSessionId(err)) {
      return false;
    }
    throw err;
  }
}
