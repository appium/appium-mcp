import type {XCUITestDriver} from 'appium-xcuitest-driver';

import {supportedXcuitestSettings} from '../../utils/embedded-driver-options.js';
import {iosApps} from '../apps.js';
import type {DriverAdapter, IOSRecordingOptions} from '../types.js';
import {embeddedCommands} from './common.js';
import {simulatorApps} from './simulator-apps.js';

export function xcuitestAdapter(driver: XCUITestDriver): DriverAdapter {
  return {
    ...embeddedCommands(driver, 'app'),
    kind: 'xcuitest',
    get supportsClassChainParentAxis() {
      // Parent steps were added in WDA 17.1.0 (appium/appium-ios#235).
      // A preinstalled runner can differ from the driver's bundled WDA.
      const version = driver.cachedWdaStatus?.build?.version;
      const match = typeof version === 'string' && /^(\d+)\.(\d+)\.\d+$/.exec(version);
      if (!match) {
        return undefined;
      }
      const major = Number(match[1]);
      return major > 17 || (major === 17 && Number(match[2]) >= 1);
    },
    getCapabilities: () => driver.caps,
    isSimulator: () => driver.isSimulator(),
    isAppInstalled: (id) => driver.isAppInstalled(id),
    listApps: async (type) =>
      driver.isSimulator() ? simulatorApps(driver) : iosApps((await driver.mobileListApps(type)) || {}),
    deepLink: async (url, id) => {
      await driver.mobileDeepLink(url, id);
    },
    shake: async () => {
      await driver.mobileShake();
    },
    pressButton: async (name) => {
      await driver.mobilePressButton(name as Parameters<typeof driver.mobilePressButton>[0]);
    },

    async updateSessionDriverSettings(settings) {
      const supported = supportedXcuitestSettings(settings);
      if (Object.keys(supported).length) {
        await driver.updateSettings(supported);
      }
    },
    setContext: (name) => driver.setContext(name || null),
    getOrientation: async () => (await driver.proxyCommand('/orientation', 'GET')) as 'LANDSCAPE' | 'PORTRAIT',
    setOrientation: (orientation) => driver.proxyCommand('/orientation', 'POST', {orientation}),
    startRecordingScreen: (options = {}) => driver.startRecordingScreen(options as IOSRecordingOptions),
    stopRecordingScreen: async () => (await driver.stopRecordingScreen({})) ?? '',
  };
}
