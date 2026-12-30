/** Keep configured secret values out of tool results and server logs. */
import {logger} from '@appium/support';
import wdioLogger from '@wdio/logger';
import type {ContentResult, FastMCP} from 'fastmcp';

import {maskSecrets, maskSecretsDeep, secretPatternSources} from './utils/secrets.js';

type ToolDef = Parameters<FastMCP['addTool']>[0];

/**
 * Mask every tool registered later. Install before plugin hooks, so that text
 * added by afterCall is masked too.
 */
export function installSecretMasking(server: FastMCP): void {
  if (!secretPatternSources().length) {
    return;
  }
  const originalAddTool = server.addTool.bind(server) as FastMCP['addTool'];
  server.addTool = ((toolDef: ToolDef) =>
    originalAddTool({
      ...toolDef,
      execute: async (args, context) => {
        let result: Awaited<ReturnType<ToolDef['execute']>>;
        try {
          result = await toolDef.execute(args, context);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const masked = maskSecrets(message);
          // Drop the original error, because its message and stack hold the value.
          throw masked === message ? err : new Error(masked);
        }
        return maskSecretsDeep(result) as ContentResult;
      },
    })) as FastMCP['addTool'];
}

/** Drivers log the commands they send, including typed text. */
export async function maskSecretsInLogs(): Promise<void> {
  const sources = secretPatternSources();
  if (!sources.length) {
    return;
  }
  const {issues} = await logger
    .getLogger()
    .unwrap()
    .loadSecureValuesPreprocessingRules(sources.map((pattern) => ({pattern})));
  if (issues.length) {
    throw new Error('Secret values cannot be masked in the Appium logs.');
  }
  // Pass an object: a string would be copied to the process environment.
  const configured = process.env.WDIO_LOG_MASKING_PATTERNS;
  const patterns = [...(configured ? [configured] : []), ...sources.map((source) => `/${source}/g`)];
  wdioLogger.setMaskingPatterns({webdriver: patterns.join(',')});
}
