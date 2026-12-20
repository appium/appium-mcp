import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../drivers/adapter.js';
import type {DriverInstance} from '../../drivers/types.js';
import {textResult, errorResult, toolErrorMessage} from '../tool-response.js';

export async function isInstalled(driver: DriverInstance, id: string): Promise<ContentResult> {
  try {
    const result = await adapterFor(driver).isAppInstalled(id);
    return textResult(result ? `App "${id}" is installed.` : `App "${id}" is not installed.`);
  } catch (err: unknown) {
    return errorResult(`Failed to check if app is installed. err: ${toolErrorMessage(err)}`);
  }
}
