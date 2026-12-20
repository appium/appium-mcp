import type {AndroidUiautomator2Driver} from 'appium-uiautomator2-driver';
import type {XCUITestDriver} from 'appium-xcuitest-driver';
import type {ContentResult} from 'fastmcp';

import {execute} from '../../command.js';
import type {DriverInstance} from '../../drivers/types.js';
import {
  getPlatformName,
  isRemoteDriverSession,
  isAndroidUiautomator2DriverSession,
  isXCUITestDriverSession,
  PLATFORM,
} from '../../session-store.js';
import {textResult, errorResult, toolErrorMessage} from '../tool-response.js';

export async function isInstalled(driver: DriverInstance, id: string): Promise<ContentResult> {
  try {
    let result: boolean;
    if (isRemoteDriverSession(driver)) {
      const platform = getPlatformName(driver);
      const params = platform === PLATFORM.android ? {appId: id} : {bundleId: id};
      const raw = await execute(driver, 'mobile: isAppInstalled', params);
      result = Boolean(raw);
    } else if (isXCUITestDriverSession(driver)) {
      result = await (driver as XCUITestDriver).isAppInstalled(id);
    } else if (isAndroidUiautomator2DriverSession(driver)) {
      result = await (driver as AndroidUiautomator2Driver).adb.isAppInstalled(id);
    } else {
      return errorResult('Unsupported driver for is_installed');
    }

    return textResult(result ? `App "${id}" is installed.` : `App "${id}" is not installed.`);
  } catch (err: unknown) {
    return errorResult(`Failed to check if app is installed. err: ${toolErrorMessage(err)}`);
  }
}
