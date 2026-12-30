import {AsyncLocalStorage} from 'node:async_hooks';

import {logger} from '@appium/support';
import type {AppiumLogger} from '@appium/types';

import {isStdioTransportLoggingConfigured, markStdioTransportLoggingConfigured} from './stdio-logging-state.js';
import {redactForLogging, redactString, type MaskText} from './utils/sensitive.js';
import {quietExistingWdioLoggers} from './utils/wdio-logging.js';

const log: AppiumLogger = logger.getLogger('appium-mcp');

// Scope the filter to the running handler, including asynchronous continuations.
// Only wrap our local logger. Appium's root logger is shared with other servers.
const toolMask = new AsyncLocalStorage<MaskText | undefined>();

/** Run a tool with the invoking server's filter, restoring the previous context on return. */
export function withToolLogMask<T>(mask: MaskText | undefined, run: () => T): T {
  return toolMask.run(mask, run);
}

for (const level of log.levels) {
  const write = log[level].bind(log);
  log[level] = (...args: unknown[]) => {
    const mask = toolMask.getStore();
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

export default log;
export {log};

// For backward compatibility, export as named exports
// Note: @appium/support logger doesn't have trace method, using debug instead
export const trace = (message: string) => log.debug(message);
export const error = (message: string) => log.error(message);
