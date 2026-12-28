import type {DriverAdapter} from '../drivers/types.js';
import type {DriverName} from '../locators/types.js';

/** Resolve the active source format for native, hybrid and browser sessions. */
export async function sourceContext(commands: DriverAdapter) {
  const capabilities = commands.getCapabilities();
  const driverName = String(
    capabilities['appium:automationName'] ?? capabilities.automationName ?? '',
  ).toLowerCase() as DriverName;
  // An attached mobile session can already be in a WebView despite a cached NATIVE_APP value.
  const isNative = ['uiautomator2', 'xcuitest', 'espresso'].includes(driverName)
    ? (await commands.getCurrentContext()) === 'NATIVE_APP'
    : !capabilities.browserName;
  return {driverName, isNative};
}
