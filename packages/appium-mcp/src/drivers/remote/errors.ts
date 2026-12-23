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
