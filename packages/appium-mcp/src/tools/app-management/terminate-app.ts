import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../drivers/adapter.js';
import type {DriverInstance} from '../../drivers/types.js';
import {getPlatformName, PLATFORM} from '../../session-store.js';
import {textResult, errorResult, toolErrorMessage} from '../tool-response.js';

export async function terminate(driver: DriverInstance, id: string): Promise<ContentResult> {
  try {
    const platform = getPlatformName(driver);
    const params = platform === PLATFORM.android ? {appId: id} : {bundleId: id};
    await adapterFor(driver).execute('mobile: terminateApp', params);
    return textResult('App terminated successfully');
  } catch (err: unknown) {
    return errorResult(`Failed to terminate app. err: ${toolErrorMessage(err)}`);
  }
}
