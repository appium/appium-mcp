import type {AndroidUiautomator2Driver} from 'appium-uiautomator2-driver';

import type {DriverAdapter, AndroidRecordingOptions} from '../types.js';
import {withChromedriver} from './chromedriver.js';
import {embeddedCommands} from './common.js';
export function uiautomator2Adapter(driver: AndroidUiautomator2Driver): DriverAdapter {
  return withChromedriver(driver, {
    ...embeddedCommands(driver),
    kind: 'uiautomator2',
    updateSessionDriverSettings: async (settings) => {
      await driver.updateSettings(settings as never);
    },
    setContext: (name) => driver.setContext(name),
    getOrientation: () => driver.getOrientation(),
    setOrientation: (value) => driver.setOrientation(value),
    startRecordingScreen: (options = {}) => driver.startRecordingScreen(options as AndroidRecordingOptions),
    stopRecordingScreen: () => driver.stopRecordingScreen({}),
  });
}
