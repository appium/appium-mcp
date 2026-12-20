import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../drivers/adapter.js';
import type {DriverInstance} from '../../drivers/types.js';
import {getPlatformName, PLATFORM} from '../../session-store.js';
import {textResult, errorResult, toolErrorMessage} from '../tool-response.js';

export async function deepLink(
  driver: DriverInstance,
  url: string,
  appId?: string,
  waitForLaunch?: boolean,
): Promise<ContentResult> {
  try {
    const platform = getPlatformName(driver);
    if (platform !== PLATFORM.android && platform !== PLATFORM.ios) {
      return errorResult(`Unsupported platform: ${platform}. Only Android and iOS are supported.`);
    }
    await adapterFor(driver).deepLink(url, appId, waitForLaunch);
    return textResult(`Successfully opened deep link "${url}"${appId ? ` with app ${appId}` : ''}`);
  } catch (err: unknown) {
    return errorResult(`Failed to open deep link "${url}". err: ${toolErrorMessage(err)}`);
  }
}
