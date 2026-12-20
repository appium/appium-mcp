import type {ContentResult} from 'fastmcp';

import {queryAppState as _queryAppState} from '../../command.js';
import type {DriverInstance} from '../../drivers/types.js';
import {textResult, errorResult, toolErrorMessage} from '../tool-response.js';

const APP_STATE_LABELS: Record<number, string> = {
  0: 'not installed',
  1: 'not running',
  2: 'running in background (suspended)',
  3: 'running in background',
  4: 'running in foreground',
};

export async function queryState(driver: DriverInstance, id: string): Promise<ContentResult> {
  try {
    const state = await _queryAppState(driver, id);
    const label = APP_STATE_LABELS[state] ?? 'unknown';
    return textResult(`App "${id}" state: ${state} (${label})`);
  } catch (err: unknown) {
    return errorResult(`Failed to query app state for "${id}": ${toolErrorMessage(err)}`);
  }
}
