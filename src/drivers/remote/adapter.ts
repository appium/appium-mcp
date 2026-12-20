import type {Element as AppiumElement} from '@appium/types';
import type {Client} from 'webdriver';

import type {DriverAdapter} from '../types.js';
import {checked} from './errors.js';

export function remoteAdapter(client: Client): DriverAdapter {
  const execute: DriverAdapter['execute'] = (cmd, params) => checked(client.executeScript(cmd, [params]));
  return {
    kind: 'remote',
    execute,
    queryAppState: async (appId) => Number(await execute('mobile: queryAppState', {appId, bundleId: appId})),
    getSessionDriverSettings: () => client.getSettings(),
    updateSessionDriverSettings: async (settings) => {
      await checked(client.updateSettings(settings));
    },
    activateApp: (id) => checked(client.activateApp(id)),
    getCurrentContext: async () => String(await checked(client.getAppiumContext())),
    getContexts: async () => (await checked(client.getAppiumContexts())).map((c) => String(c)),
    async setContext(name) {
      if (!name) throw new Error('Context name is required');
      await checked(client.switchAppiumContext(name));
    },
    setValue: (id, text) => checked(client.elementSendKeys(id, text)),
    clearElement: async (id) => {
      await checked(client.elementClear(id));
    },
    elementClick: async (id) => {
      await checked(client.elementClick(id));
    },
    findElement: (strategy, selector) => checked(client.findElement(strategy, selector)),
    findElements: (strategy, selector) => checked(client.findElements(strategy, selector)),
    getElementRect: (id) => checked(client.getElementRect(id)),
    getWindowRect: () => checked(client.getWindowRect()),
    performActions: async (actions) => {
      await checked(client.performActions(actions));
    },
    getPageSource: () => checked(client.getPageSource()),
    getScreenshot: (id) => checked(id ? client.takeElementScreenshot(id) : client.takeScreenshot()),
    getElementText: (id) => checked(client.getElementText(id)),
    getElementAttribute: (id, name) => checked(client.getElementAttribute(id, name)),
    getActiveElement: async () => (await checked(client.getActiveElement())) as unknown as AppiumElement,
    getOrientation: async () => (await checked(client.getOrientation())) as 'LANDSCAPE' | 'PORTRAIT',
    setOrientation: async (orientation) => {
      await checked(client.setOrientation(orientation));
    },
    async startRecordingScreen() {
      throw new Error('startRecordingScreen is not supported for this driver');
    },
    async stopRecordingScreen() {
      throw new Error('stopRecordingScreen is not supported for this driver');
    },
    back: async () => {
      await checked(client.back());
    },
  };
}
