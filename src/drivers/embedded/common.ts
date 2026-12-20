import type {ActionSequence} from '@appium/types';

import {validateEmbeddedAppPath} from '../../utils/remote-app-policy.js';
import type {EmbeddedDriver, DriverAdapter, DeviceCommands} from '../types.js';

type SharedCommands = Omit<
  DriverAdapter,
  | keyof DeviceCommands
  | 'kind'
  | 'updateSessionDriverSettings'
  | 'setContext'
  | 'getOrientation'
  | 'setOrientation'
  | 'startRecordingScreen'
  | 'stopRecordingScreen'
>;

export function embeddedCommands(
  driver: EmbeddedDriver,
  appKey: 'appPath' | 'app',
): SharedCommands & Pick<DeviceCommands, 'installApp'> {
  return {
    async installApp(path) {
      validateEmbeddedAppPath(path);
      await driver.execute('mobile: installApp', {[appKey]: path});
    },
    execute: (cmd, params) => driver.execute(cmd, params),
    queryAppState: (id) => driver.queryAppState(id),
    getSessionDriverSettings: () => driver.getSettings(),
    activateApp: (id) => driver.activateApp(id),
    getCurrentContext: () => driver.getCurrentContext(),
    getContexts: async () => (await driver.getContexts()) as string[],
    setValue: (id, text) => driver.setValue(text, id),
    clearElement: async (id) => {
      await driver.clear(id);
    },
    elementClick: (id) => driver.click(id),
    findElement: (strategy, selector) => driver.findElement(strategy, selector),
    findElements: (strategy, selector) => driver.findElements(strategy, selector),
    getElementRect: (id) => driver.getElementRect(id),
    getWindowRect: () => driver.getWindowRect(),
    performActions: (actions) => driver.performActions(actions as ActionSequence[]),
    getPageSource: () => driver.getPageSource(),
    getScreenshot: (id) => (id ? driver.getElementScreenshot(id) : driver.getScreenshot()),
    getElementText: (id) => driver.getText(id),
    getElementAttribute: (id, name) => driver.getAttribute(name, id),
    getActiveElement: () => driver.active(),
    back: () => driver.back(),
  };
}
