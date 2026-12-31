import {logger} from '@appium/support';
import type {AppiumLogger} from '@appium/types';

import {isStdioTransportLoggingConfigured, markStdioTransportLoggingConfigured} from './stdio-logging-state.js';
import {getSecretPatterns, maskSecrets} from './utils/secret-masking.js';
import {getToolMask, redactForLogging, redactString} from './utils/sensitive.js';
import {prependWebdriverMaskingPatterns, quietExistingWdioLoggers} from './utils/wdio-logging.js';

const log: AppiumLogger = logger.getLogger('appium-mcp');

export {withToolLogMask} from './utils/sensitive.js';

for (const level of log.levels) {
  const write = log[level].bind(log);
  log[level] = (...args: unknown[]) => {
    const mask = getToolMask();
    if (!mask) {
      return write(...args);
    }
    write(
      ...args.map((arg) => {
        if (arg instanceof Error) {
          return redactString(arg.stack || arg.message, mask);
        }
        return typeof arg === 'string' ? redactString(arg, mask) : redactForLogging(arg, mask);
      }),
    );
  };
}

/** Reinstall driver masking when a host resets its loggers between server starts. */
export function maskSecretsInLogs(): void {
  const patterns = getSecretPatterns();
  if (!patterns.length) {
    return;
  }

  // Appium emits after host filtering but before recording or writing the message.
  // Its silent test stub has no event API.
  const root = log.unwrap();
  if (typeof root.prependListener === 'function' && root.listeners('log')[0] !== maskDriverMessage) {
    root.off('log', maskDriverMessage);
    root.prependListener('log', maskDriverMessage);
  }
  prependWebdriverMaskingPatterns(patterns);
}

/**
 * npmlog must not write to stdout (stdio JSON-RPC). Skip if the host already set a custom stream.
 * @appium/logger 3 routes error-level output to a separate `errorStream`, so guard both.
 */
export function ensureLoggerWritesToStderr(): void {
  const root = log.unwrap();
  if (root.stream === process.stdout) {
    root.stream = process.stderr;
  }
  if (root.errorStream === process.stdout) {
    root.errorStream = process.stderr;
  }
}

/** stdio transport: drop info/debug so they cannot sit on stdout. */
export function configureStdioTransportLogging(): void {
  if (isStdioTransportLoggingConfigured()) {
    return;
  }
  markStdioTransportLoggingConfigured();
  ensureLoggerWritesToStderr();
  log.level = 'warn';
  quietExistingWdioLoggers();
}

function maskDriverMessage(entry: {message: string}): void {
  entry.message = maskSecrets(entry.message);
}

export default log;
export {log};

// For backward compatibility, export as named exports
// Note: @appium/support logger doesn't have trace method, using debug instead
export const trace = (message: string) => log.debug(message);
export const error = (message: string) => log.error(message);
