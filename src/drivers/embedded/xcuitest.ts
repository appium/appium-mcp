import type {XCUITestDriver} from 'appium-xcuitest-driver';

import {supportedXcuitestSettings} from '../../utils/embedded-driver-options.js';
import type {DriverAdapter, IOSRecordingOptions} from '../types.js';
import {embeddedCommands} from './common.js';
export function xcuitestAdapter(driver: XCUITestDriver): DriverAdapter {
  return {
    ...embeddedCommands(driver),
    kind: 'xcuitest',
    async updateSessionDriverSettings(settings) {
      const supported = supportedXcuitestSettings(settings);
      if (Object.keys(supported).length) await driver.updateSettings(supported);
    },
    setContext: (name) => driver.setContext(name || null),
    getOrientation: async () => (await driver.proxyCommand('/orientation', 'GET')) as 'LANDSCAPE' | 'PORTRAIT',
    setOrientation: (orientation) => driver.proxyCommand('/orientation', 'POST', {orientation}),
    startRecordingScreen: (options = {}) => driver.startRecordingScreen(options as IOSRecordingOptions),
    stopRecordingScreen: async () => (await driver.stopRecordingScreen({})) ?? '',
  };
}
