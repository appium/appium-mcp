import {webDriverErrorCode} from '../../utils/webdriver-errors.js';

// A client may resolve with a WebDriver error instead of rejecting. Ordinary
// commands can return arbitrary user data, so only inspect the top level here.
export async function checked<T>(operation: Promise<T>): Promise<T> {
  const result = await operation;
  throwIfRemoteError(result);
  return result;
}

interface WebDriverFailure {
  code?: unknown;
  opts?: {method?: unknown};
  error?: unknown;
  message?: unknown;
  value?: {error?: unknown};
}

function asFailure(payload: unknown): WebDriverFailure {
  return payload && typeof payload === 'object' ? (payload as WebDriverFailure) : {};
}

const TRANSIENT_READ_ERRORS = new Set([
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

// Opt in at the call site. A GET alone does not guarantee a side-effect-free command.
export async function retryRead<T>(operation: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await operation();
  } catch (err) {
    const {code, opts} = asFailure(err);
    // Avoid paying a long driver timeout twice. Fail closed if the client
    // doesn't supply the request method or reports a WebDriver error.
    if (
      performance.now() - started >= 1000 ||
      opts?.method !== 'GET' ||
      webDriverErrorCode(err) !== 'Error' ||
      typeof code !== 'string' ||
      !TRANSIENT_READ_ERRORS.has(code)
    ) {
      throw err;
    }
    return operation();
  }
}

function throwIfRemoteError(payload: unknown): void {
  const {error, message} = asFailure(payload);
  if (typeof error === 'string') {
    const failure = new Error(typeof message === 'string' && message.length > 0 ? message : error);
    failure.name = error;
    throw failure;
  }
}

/** Return false only for confirmed expiration. Propagate every other failure. */
export async function sessionCommandSucceeded(operation: () => Promise<unknown>): Promise<boolean> {
  try {
    const result = await checked(operation());
    // Probes and DELETE may also return a complete W3C response envelope.
    throwIfRemoteError(asFailure(result).value);
    return true;
  } catch (err) {
    if (webDriverErrorCode(err) === 'invalid session id') {
      return false;
    }
    throw err;
  }
}
