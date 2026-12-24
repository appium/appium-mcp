import {uiautomator2Adapter} from './embedded/uiautomator2.js';
import {xcuitestAdapter} from './embedded/xcuitest.js';
import {isAndroidUiautomator2DriverSession, isXCUITestDriverSession, isRemoteDriverSession} from './identity.js';
import {remoteAdapter} from './remote/adapter.js';
import {sessionCommandSucceeded} from './remote/errors.js';
import type {DriverInstance, DriverAdapter} from './types.js';

// Keep the public plugin session shape and the original driver identity intact.
const adapters = new WeakMap<DriverInstance, DriverAdapter>();

export function adapterFor(driver: DriverInstance): DriverAdapter {
  const cached = adapters.get(driver);
  if (cached) {
    return cached;
  }
  const adapter = isAndroidUiautomator2DriverSession(driver)
    ? uiautomator2Adapter(driver)
    : isXCUITestDriverSession(driver)
      ? xcuitestAdapter(driver)
      : remoteAdapter(driver);
  adapters.set(driver, adapter);
  return adapter;
}

export async function deleteDriverSession(driver: DriverInstance): Promise<void> {
  if (isRemoteDriverSession(driver)) {
    // Both a successful DELETE and an explicit invalid session id mean it is gone.
    await sessionCommandSucceeded(() => driver.deleteSession());
  } else {
    await driver.deleteSession();
  }
}
