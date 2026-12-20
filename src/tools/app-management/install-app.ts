import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../drivers/adapter.js';
import type {DriverInstance} from '../../drivers/types.js';
import {errorResult, textResult, toolErrorMessage} from '../tool-response.js';
import {invalidateAppListCache} from './resolve-app-id.js';

export async function install(driver: DriverInstance, path: string): Promise<ContentResult> {
  try {
    await adapterFor(driver).installApp(path);
    invalidateAppListCache(driver);
    return textResult('App installed successfully');
  } catch (err: unknown) {
    return errorResult(`Failed to install app. err: ${toolErrorMessage(err)}`);
  }
}
