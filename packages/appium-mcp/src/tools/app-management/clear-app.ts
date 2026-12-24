import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../drivers/adapter.js';
import type {DriverInstance} from '../../drivers/types.js';
import {getPlatformName, PLATFORM} from '../../session-store.js';
import {textResult, errorResult, toolErrorMessage} from '../tool-response.js';

export async function clear(driver: DriverInstance, id: string): Promise<ContentResult> {
  try {
    const platform = getPlatformName(driver);
    const params = platform === PLATFORM.android ? {appId: id} : {bundleId: id};
    await adapterFor(driver).execute('mobile: clearApp', params);
    return textResult(`App data cleared successfully: ${id}`);
  } catch (err: unknown) {
    return errorResult(`Failed to clear app data. err: ${toolErrorMessage(err)}`);
  }
}
