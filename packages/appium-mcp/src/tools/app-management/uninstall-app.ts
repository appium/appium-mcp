import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../drivers/adapter.js';
import type {DriverInstance} from '../../drivers/types.js';
import {getPlatformName, PLATFORM} from '../../session-store.js';
import {textResult, errorResult, toolErrorMessage} from '../tool-response.js';
import {invalidateAppListCache} from './resolve-app-id.js';

export async function uninstall(driver: DriverInstance, id: string, keepData?: boolean): Promise<ContentResult> {
  try {
    const platform = getPlatformName(driver);
    const params = platform === PLATFORM.android ? {appId: id, keepData: keepData ?? false} : {bundleId: id};
    const removed = await adapterFor(driver).execute('mobile: removeApp', params);
    if (removed) {
      invalidateAppListCache(driver);
    }
    return textResult(
      removed ? `App uninstalled successfully: ${id}` : `App "${id}" was not installed, nothing to uninstall.`,
    );
  } catch (err: unknown) {
    return errorResult(`Failed to uninstall app. err: ${toolErrorMessage(err)}`);
  }
}
