import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../drivers/adapter.js';
import type {DriverInstance} from '../../drivers/types.js';
import {textResult, errorResult, toolErrorMessage} from '../tool-response.js';

export async function activate(driver: DriverInstance, id: string): Promise<ContentResult> {
  try {
    await adapterFor(driver).activateApp(id);
    return textResult(`App ${id} activated correctly.`);
  } catch (err: unknown) {
    return errorResult(`Error activating the app ${id}: ${toolErrorMessage(err)}`);
  }
}
