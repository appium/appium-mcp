import type {ContentResult} from 'fastmcp';

import {execute} from '../../command.js';
import type {DriverInstance} from '../../drivers/types.js';
import {getPlatformName, isRemoteDriverSession, PLATFORM} from '../../session-store.js';
import {validateEmbeddedAppPath} from '../../utils/remote-app-policy.js';
import {errorResult, textResult, toolErrorMessage} from '../tool-response.js';
import {invalidateAppListCache} from './resolve-app-id.js';

export async function install(driver: DriverInstance, path: string): Promise<ContentResult> {
  try {
    if (!isRemoteDriverSession(driver)) {
      validateEmbeddedAppPath(path);
    }
    const platform = getPlatformName(driver);
    const params = platform === PLATFORM.android ? {appPath: path} : {app: path};
    await execute(driver, 'mobile: installApp', params);
    invalidateAppListCache(driver);
    return textResult('App installed successfully');
  } catch (err: unknown) {
    return errorResult(`Failed to install app. err: ${toolErrorMessage(err)}`);
  }
}
