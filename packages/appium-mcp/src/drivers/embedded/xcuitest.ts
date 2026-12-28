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
    executeWebScript: (script) => driver.execute(script, []),
    getCapabilities: () => driver.caps,
    isSimulator: () => driver.isSimulator(),
    isAppInstalled: (id) => driver.isAppInstalled(id),
    listApps: async (type) =>
      driver.isSimulator() ? simulatorApps(driver, type) : iosApps((await driver.mobileListApps(type)) || {}),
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
