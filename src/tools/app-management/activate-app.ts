import type {ContentResult} from 'fastmcp';

import {activateApp as _activateApp} from '../../command.js';
import type {DriverInstance} from '../../drivers/types.js';
import {textResult, errorResult, toolErrorMessage} from '../tool-response.js';

export async function activate(driver: DriverInstance, id: string): Promise<ContentResult> {
  try {
    await _activateApp(driver, id);
    return textResult(`App ${id} activated correctly.`);
  } catch (err: unknown) {
    return errorResult(`Error activating the app ${id}: ${toolErrorMessage(err)}`);
  }
}
