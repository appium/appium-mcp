import {plist} from '@appium/support';
import type {Element as AppiumElement} from '@appium/types';
import {CommandRuntimeOptions, type Client} from 'webdriver';
import {z} from 'zod';

import {androidApps, iosApps, iosSimulatorApps} from '../apps.js';
import {getPlatformName, PLATFORM} from '../identity.js';
import type {DriverAdapter} from '../types.js';
import {checked, retryRead} from './errors.js';

function checkedRead<T>(operation: () => Promise<T>): Promise<T> {
  return checked(retryRead(operation));
}

function contextId(context: string | {id: string}): string {
  return typeof context === 'string' ? context : context.id;
}

const simulatorAppList = z.record(
  z.string(),
  z.object({
    ApplicationType: z.string(),
    CFBundleDisplayName: z.string().optional(),
    CFBundleName: z.string().optional(),
    name: z.string().optional(),
  }),
);

function parseSimulatorApps(result: {stdout?: unknown; code?: unknown}) {
  if (typeof result?.stdout !== 'string' || (result.code != null && result.code !== 0 && result.code !== '0')) {
    throw new Error('Could not retrieve the simulator app list');
  }
  // The OpenStep reader does not decode simctl's \Uhhhh escapes. Preserve
  // literal backslashes and keep decoded quotes and backslashes inside strings.
  const source = result.stdout.replace(/\\\\|\\U([\da-fA-F]{4})/g, (token, hex) => {
    if (!hex) {
      return token;
    }
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return char === '"' || char === '\\' ? '\\' + char : char;
  });
  const parsed = simulatorAppList.safeParse(plist.parsePlist(source));
  if (!parsed.success) {
    throw new Error('Invalid simulator app list');
  }
  return parsed.data;
}

export function remoteAdapter(client: Client): DriverAdapter {
  const execute: DriverAdapter['execute'] = (cmd, params) => checked(client.executeScript(cmd, [params]));
  // Each adapter belongs to one client. Share concurrent probes and retry failures.
  let simulator: Promise<boolean> | undefined;
  async function probeSimulator(): Promise<boolean> {
    const info = await execute('mobile: deviceInfo', {});
    if (typeof info?.isSimulator !== 'boolean') {
      throw new Error('mobile: deviceInfo did not return a boolean isSimulator');
    }
    return info.isSimulator;
  }

  async function isSimulator() {
    if (getPlatformName(client) !== PLATFORM.ios) {
      return false;
    }
    const pending = (simulator ??= probeSimulator());
    try {
      return await pending;
    } catch (error) {
      if (simulator === pending) {
        simulator = undefined;
      }
      throw error;
    }
  }

  return {
    kind: 'remote',
    executeWebScript:
      typeof client.executeScript === 'function' ? (script) => checked(client.executeScript(script, [])) : undefined,
    getWindowHandle: () => checkedRead(() => client.getWindowHandle()),
    navigateBrowser: (url) => checked(client.navigateTo(url)),
    getChromeCapabilities: () =>
      getPlatformName(client) === PLATFORM.android
        ? checked(client.executeScript('mobile: getChromeCapabilities', []))
        : Promise.resolve(client.capabilities),
    getAppiumExtensions: () => checkedRead(() => client.getAppiumExtensions()),
    getCapabilities: () => client.capabilities,
    isSimulator,
    async installApp(path) {
      await execute('mobile: installApp', getPlatformName(client) === PLATFORM.android ? {appPath: path} : {app: path});
    },
    isAppInstalled: async (id) =>
      Boolean(
        await execute(
          'mobile: isAppInstalled',
          getPlatformName(client) === PLATFORM.android ? {appId: id} : {bundleId: id},
        ),
      ),
    async listApps(applicationType) {
      const platform = getPlatformName(client);
      if (platform === PLATFORM.android) {
        return androidApps(await execute('mobile: listApps', {}));
      }
      if (platform === PLATFORM.ios) {
        if (await isSimulator()) {
          const result = await execute('mobile: simctl', {command: 'listapps', timeout: 5000});
          return iosSimulatorApps(parseSimulatorApps(result), applicationType);
        }
        return iosApps((await execute('mobile: listApps', {applicationType})) || {});
      }
      throw new Error(`listApps is not implemented for platform: ${platform}`);
    },
    async deepLink(url, id, waitForLaunch) {
      const android = getPlatformName(client) === PLATFORM.android;
      const params: Record<string, unknown> = {url};
      if (id != null) {
        params[android ? 'package' : 'bundleId'] = id;
      }
      if (android && waitForLaunch != null) {
        params.waitForLaunch = waitForLaunch;
      }
      await execute('mobile: deepLink', params);
    },
    shake: async () => {
      await execute('mobile: shake', {});
    },
    openNotifications: async () => {
      await execute('mobile: openNotifications', {});
    },
    pressKey: async (keycode, isLongPress) => {
      await execute('mobile: pressKey', {keycode, isLongPress});
    },
    pressButton: async (name) => {
      await execute('mobile: pressButton', {name});
    },

    execute,
    queryAppState: async (appId) => Number(await execute('mobile: queryAppState', {appId, bundleId: appId})),
    getSessionDriverSettings: () => retryRead(() => client.getSettings()),
    updateSessionDriverSettings: async (settings) => {
      await checked(client.updateSettings(settings));
    },
    activateApp: (id) => checked(client.activateApp(id)),
    getCurrentContext: async () => contextId(await checkedRead(() => client.getAppiumContext())),
    getContexts: async () => (await checkedRead(() => client.getAppiumContexts())).map(contextId),
    async setContext(name) {
      if (!name) {
        throw new Error('Context name is required');
      }
      await checked(client.switchAppiumContext(name));
    },
    setValue(id, text, sensitive) {
      const options = sensitive ? [new CommandRuntimeOptions({mask: true})] : [];
      // The protocol types do not declare the trailing options.
      return checked(client.elementSendKeys(...([id, text, ...options] as unknown as [string, string])));
    },
    clearElement: async (id) => {
      await checked(client.elementClear(id));
    },
    elementClick: async (id) => {
      await checked(client.elementClick(id));
    },
    findElement: (strategy, selector) => checked(client.findElement(strategy, selector)),
    findElements: (strategy, selector) => checked(client.findElements(strategy, selector)),
    getElementRect: (id) => checkedRead(() => client.getElementRect(id)),
    getWindowRect: () => checkedRead(() => client.getWindowRect()),
    performActions: async (actions) => {
      await checked(client.performActions(actions));
    },
    getPageSource: () => checkedRead(() => client.getPageSource()),
    // Taking an element screenshot can scroll the element into view.
    getScreenshot: (id) =>
      id ? checked(client.takeElementScreenshot(id)) : checkedRead(() => client.takeScreenshot()),
    getElementText: (id) => checkedRead(() => client.getElementText(id)),
    getElementAttribute: (id, name) => checkedRead(() => client.getElementAttribute(id, name)),
    getActiveElement: async () => (await checkedRead(() => client.getActiveElement())) as unknown as AppiumElement,
    getAlertText: () => checkedRead(() => client.getAlertText()),
    getOrientation: async () => (await checkedRead(() => client.getOrientation())) as 'LANDSCAPE' | 'PORTRAIT',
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
