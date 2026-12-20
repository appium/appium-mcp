import type {AndroidUiautomator2Driver} from 'appium-uiautomator2-driver';

import {androidApps} from '../apps.js';
import type {DriverAdapter, AndroidRecordingOptions} from '../types.js';
import {withChromedriver} from './chromedriver.js';
import {embeddedCommands} from './common.js';

export function uiautomator2Adapter(driver: AndroidUiautomator2Driver): DriverAdapter {
  return withChromedriver(driver, {
    ...embeddedCommands(driver, 'appPath'),
    kind: 'uiautomator2',
    getCapabilities: () => driver.caps,
    isSimulator: () => false,
    isAppInstalled: (id) => driver.adb.isAppInstalled(id),
    listApps: async () => androidApps((await driver.mobileListApps()) || {}),
    deepLink: async (url, id, wait) => {
      await driver.mobileDeepLink(url, id, wait ?? true);
    },
    openNotifications: async () => {
      await driver.openNotifications();
    },
    pressKey: async (key, long) => {
      await driver.mobilePressKey(key, undefined, undefined, long);
    },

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
