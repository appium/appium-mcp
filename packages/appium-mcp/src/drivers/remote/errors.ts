export async function checked<T>(operation: Promise<T>): Promise<T> {
  const result = await operation;
  throwIfSwallowedRemoteError(result);
  return result;
}

function throwIfSwallowedRemoteError(result: unknown): void {
  if (
    typeof result === 'object' &&
    result !== null &&
    'error' in result &&
    typeof (result as {error?: unknown}).error === 'string'
  ) {
    const {error, message} = result as {error: string; message?: unknown};
    const err = new Error(typeof message === 'string' && message.length > 0 ? message : error);
    err.name = error;
    throw err;
  }
}

// Session probes and deletion can return a W3C error instead of rejecting.
// Only the protocol code proves expiration, never HTTP status or message text.
export async function sessionCommandSucceeded(operation: () => Promise<unknown>): Promise<boolean> {
  try {
    const result = await checked(operation());
    if (result && typeof result === 'object' && 'value' in result) {
      throwIfSwallowedRemoteError(result.value);
    }
    return true;
  } catch (err) {
    const failure = err as {name?: unknown; error?: unknown; value?: {error?: unknown}} | null;
    const code = failure?.error ?? failure?.value?.error ?? failure?.name;
    if (code === 'invalid session id') {
      return false;
    }
    throw err;
  }
}
