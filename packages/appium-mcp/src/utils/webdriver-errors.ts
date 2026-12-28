/** Prefer the protocol code over the client's Error.name. Messages can be ambiguous. */
export function webDriverErrorCode(failure: unknown): unknown {
  if (!failure || typeof failure !== 'object') {
    return undefined;
  }
  const {error, value, name} = failure as {error?: unknown; value?: {error?: unknown}; name?: unknown};
  return error ?? value?.error ?? name;
}

/** Only an explicit rejection of the command allows trying a different gesture. */
export function rethrowUnlessUnsupported(failure: unknown): void {
  const code = webDriverErrorCode(failure);
  if (code !== 'unknown command' && code !== 'unknown method' && code !== 'unsupported operation') {
    throw failure;
  }
}
