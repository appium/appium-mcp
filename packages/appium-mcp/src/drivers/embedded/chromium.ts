import type {ChromiumDriver} from 'appium-chromium-driver';

import {identifyDriver} from '../identity.js';
import type {DriverAdapter} from '../types.js';

// ChromeDriver's negotiated capabilities are not present in driver.caps.
const negotiated = new WeakMap<ChromiumDriver, unknown>();

export async function startChromium() {
  const {ChromiumDriver} = await import('appium-chromium-driver');
  const driver = identifyDriver(new ChromiumDriver(), 'chromium');
  const executable = process.env.APPIUM_MCP_CHROMEDRIVER;
  const capabilities = {
    platformName:
      new Map([
        ['win32', 'windows'],
        ['darwin', 'mac'],
      ]).get(process.platform) ?? 'linux',
    browserName: 'chrome',
    'appium:automationName': 'Chromium',
    ...(executable && {'appium:executable': executable}),
    'goog:chromeOptions': {args: ['--headless=new', '--no-first-run']},
  };
  const [sessionId, caps] = await driver.createSession({alwaysMatch: capabilities, firstMatch: [{}]});
  negotiated.set(driver, caps);
  return {driver, sessionId, capabilities};
}

export function chromiumAdapter(driver: ChromiumDriver): DriverAdapter {
  function proxy<T>(path: string, method: 'POST' | 'GET' = 'GET', body?: object): Promise<T> {
    if (!driver.proxyCommand) {
      throw new Error('Chromium proxy is inactive');
    }
    return driver.proxyCommand<object, T>(path, method, body);
  }
  const element = (id: string, path: string) => '/element/' + encodeURIComponent(id) + '/' + path;
  const unsupported = async (): Promise<never> => {
    throw new Error('This mobile operation is unavailable in desktop Chromium.');
  };
  return {
    kind: 'chromium',
    getCapabilities: () => ({browserName: 'chrome', automationName: 'Chromium'}),
    getChromeCapabilities: async () => negotiated.get(driver),
    getWindowHandle: () => proxy('/window'),
    navigateBrowser: (url) => proxy('/url', 'POST', {url}),
    executeWebScript: (script) => proxy('/execute/sync', 'POST', {script, args: []}),
    getCurrentContext: async () => 'CHROMIUM',
    getContexts: async () => ['CHROMIUM'],
    getPageSource: () => proxy('/source'),
    getScreenshot: (id) => proxy(id ? element(id, 'screenshot') : '/screenshot'),
    getWindowRect: () => proxy('/window/rect'),
    getActiveElement: () => proxy('/element/active'),
    findElement: (using, value) => proxy('/element', 'POST', {using, value}),
    findElements: (using, value) => proxy('/elements', 'POST', {using, value}),
    getElementRect: (id) => proxy(element(id, 'rect')),
    getElementText: (id) => proxy(element(id, 'text')),
    getElementAttribute: (id, name) => proxy(element(id, 'attribute/' + encodeURIComponent(name))),
    elementClick: (id) => proxy(element(id, 'click'), 'POST', {}),
    clearElement: (id) => proxy(element(id, 'clear'), 'POST', {}),
    setValue: (id, text) => proxy(element(id, 'value'), 'POST', {text}),
    performActions: (actions) => proxy('/actions', 'POST', {actions}),
    back: () => proxy('/back', 'POST', {}),
    execute: unsupported,
    setContext: unsupported,
    isSimulator: unsupported,
    installApp: unsupported,
    isAppInstalled: unsupported,
    listApps: unsupported,
    activateApp: unsupported,
    queryAppState: unsupported,
    deepLink: unsupported,
    getOrientation: unsupported,
    setOrientation: unsupported,
    getSessionDriverSettings: unsupported,
    updateSessionDriverSettings: unsupported,
    startRecordingScreen: unsupported,
    stopRecordingScreen: unsupported,
  };
}
