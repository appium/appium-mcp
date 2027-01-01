import {chromiumAdapter} from './embedded/chromium.js';
import {uiautomator2Adapter} from './embedded/uiautomator2.js';
import {xcuitestAdapter} from './embedded/xcuitest.js';
import {
  getPlatformName,
  PLATFORM,
  isAndroidUiautomator2DriverSession,
  isXCUITestDriverSession,
  isRemoteDriverSession,
  isChromiumSession,
} from './identity.js';
import {toolAdapter} from './observation.js';
import {remoteAdapter} from './remote/adapter.js';
import {sessionCommandSucceeded} from './remote/errors.js';
import type {DriverInstance, DriverAdapter, InstalledApp} from './types.js';

// Keep the public plugin session shape and the original driver identity intact.
const adapters = new WeakMap<DriverInstance, DriverAdapter>();

export function adapterFor(driver: DriverInstance): DriverAdapter {
  const cached = toolAdapter(driver) ?? adapters.get(driver);
  if (cached) {
    return cached;
  }
  let adapter: DriverAdapter;
  if (isAndroidUiautomator2DriverSession(driver)) {
    adapter = uiautomator2Adapter(driver);
  } else if (isXCUITestDriverSession(driver)) {
    adapter = xcuitestAdapter(driver);
  } else if (isChromiumSession(driver)) {
    adapter = chromiumAdapter(driver);
  } else {
    adapter = remoteAdapter(driver);
  }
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

// iOS devices expose separate user and system lists. A partial result is
// useful for fuzzy lookup but cannot establish that a name is unambiguous.
export async function listInstalledApps(driver: DriverInstance, requireComplete: boolean): Promise<InstalledApp[]> {
  const commands = adapterFor(driver);
  if (getPlatformName(driver) !== PLATFORM.ios || (await commands.isSimulator())) {
    // Omit the type so a single simulator query includes system apps too.
    return commands.listApps();
  }
  const results = await Promise.allSettled([commands.listApps('User'), commands.listApps('System')]);
  const failures = results.filter((result) => result.status === 'rejected');
  if (failures.length === results.length || (requireComplete && failures.length > 0)) {
    throw failures[0].reason;
  }
  const apps = new Map<string, InstalledApp>();
  for (const result of results) {
    if (result.status === 'rejected') {
      continue;
    }
    for (const app of result.value) {
      if (!apps.has(app.packageName)) {
        apps.set(app.packageName, app);
      }
    }
  }
  return [...apps.values()];
}
