import {join, sep} from 'node:path';

import {afterEach, beforeEach, expect, jest, test} from '@jest/globals';

const getEnv = jest.fn<(udid: string, name: string) => Promise<string>>();
const downloadWda = jest.fn<(...args: any[]) => Promise<string>>();
jest.unstable_mockModule('../../../tools/ios/download-wda.js', () => ({downloadWda, wdaVersion: '16.17.7'}));

const boot = jest.fn<(udid: string) => Promise<void>>();
const waitForBoot = jest.fn<(udid: string, options: {timeoutMs: number}) => Promise<void>>();
const installApp = jest.fn<(...args: any[]) => Promise<void>>();
const launchApp = jest.fn<(...args: any[]) => Promise<void>>();
const terminateApp = jest.fn<(...args: any[]) => Promise<void>>();
const isAppInstalled = jest.fn<(...args: any[]) => Promise<boolean>>();
const listProcesses = jest.fn<(udid: string) => Promise<{name: string}[]>>();
const getAppContainer = jest.fn<(...args: any[]) => Promise<string>>();
jest.unstable_mockModule('@appium/coresim', () => ({
  NativeSimctl: class {
    getEnv = getEnv;
    bootDevice = boot;
    waitForBoot = waitForBoot;
    installApp = installApp;
    launchApp = launchApp;
    terminateApp = terminateApp;
    isAppInstalled = isAppInstalled;
    listProcesses = listProcesses;
    getAppContainer = getAppContainer;
  },
}));
const listSimulators = jest.fn<() => Promise<any[]>>();
// WebDriverAgentLib version by the path of the app bundle that embeds it.
const wdaLibVersions = new Map<string, string>();
// Built without node:path so the lookup is the same on every host.
const WDA_LIB_MANIFEST_SUFFIX = '/WebDriverAgentLib.framework/Info.plist';
const releaseReservedPort = jest.fn();

jest.unstable_mockModule('../../../logger.js', () => ({
  log: {debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn()},
}));

jest.unstable_mockModule('../../../devicemanager/ios-manager.js', () => ({
  IOSManager: {getInstance: () => ({listSimulators})},
}));
jest.unstable_mockModule('../../../utils/ports.js', () => ({
  findFreePort: jest.fn(async () => 8201),
  releaseReservedPort,
}));
jest.unstable_mockModule('@appium/support', () => ({
  fs: {
    hasAccess: jest.fn(async () => true),
    readdir: jest.fn(async () => ['1.0.0']),
    stat: jest.fn(async () => ({isDirectory: () => true})),
    glob: jest.fn(async (_pattern: string, {cwd}: {cwd: string}) =>
      wdaLibVersions.has(cwd) ? [`${cwd}${WDA_LIB_MANIFEST_SUFFIX}`] : [],
    ),
  },
  net: {},
  zip: {},
  plist: {
    parsePlistFile: jest.fn(async (file: string) =>
      file.endsWith(WDA_LIB_MANIFEST_SUFFIX)
        ? {CFBundleShortVersionString: wdaLibVersions.get(file.slice(0, -WDA_LIB_MANIFEST_SUFFIX.length))}
        : {CFBundleIdentifier: 'custom.WebDriverAgentRunner'},
    ),
  },
}));
const {default: register} = await import('../../../tools/ios/prepare-ios-simulator.js');
let execute: (args: any) => Promise<any>;
register({
  addTool: (tool: any) => {
    execute = tool.execute;
  },
} as any);
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
const originalWdaPath = process.env.APPIUM_MCP_WDA_APP_PATH;

beforeEach(() => {
  jest.clearAllMocks();
  getEnv.mockResolvedValue('arm64');
  Object.defineProperty(process, 'platform', {value: 'darwin'});
  process.env.APPIUM_MCP_WDA_APP_PATH = '/mock/WDA.app';
  listSimulators.mockResolvedValue([{name: 'iPhone', udid: 'sim', state: 'Shutdown'}]);
  boot.mockResolvedValue();
  waitForBoot.mockResolvedValue();
  isAppInstalled.mockResolvedValue(false);
  listProcesses.mockResolvedValue([]);
  getAppContainer.mockResolvedValue('/installed/WDA.app');
  wdaLibVersions.clear();
  jest.spyOn(globalThis, 'fetch').mockResolvedValue({ok: true} as Response);
});
afterEach(() => {
  jest.restoreAllMocks();
  Object.defineProperty(process, 'platform', originalPlatform);
  if (originalWdaPath === undefined) {
    delete process.env.APPIUM_MCP_WDA_APP_PATH;
  } else {
    process.env.APPIUM_MCP_WDA_APP_PATH = originalWdaPath;
  }
});
async function prepare(args: any = {}) {
  const response = await execute({udid: 'sim', ...args});
  return JSON.parse(response.content[0].text);
}

test('waits for boot completion before reporting readiness', async () => {
  expect((await prepare({skipWda: true})).ready).toBe(true);
  expect(boot).toHaveBeenCalledWith('sim');
  expect(boot).toHaveBeenCalledTimes(1);
  expect(waitForBoot).toHaveBeenCalledWith('sim', {timeoutMs: 120000});
  expect(boot.mock.invocationCallOrder[0]).toBeLessThan(waitForBoot.mock.invocationCallOrder[0]);
});

test('skips booting an already booted simulator', async () => {
  listSimulators.mockResolvedValue([{name: 'iPhone', udid: 'sim', state: 'Booted'}]);
  expect((await prepare({skipWda: true})).boot.status).toBe('skipped');
  expect(boot).not.toHaveBeenCalled();
});

test('reports boot monitor failure without proceeding to WDA', async () => {
  waitForBoot.mockRejectedValue(new Error('boot timed out'));
  const result = await prepare();
  expect(result.ready).toBe(false);
  expect(result.boot).toEqual({status: 'failed', detail: 'boot timed out'});
  expect(installApp).not.toHaveBeenCalled();
});

test('installs the selected WDA bundle and passes its reserved port in the native environment', async () => {
  const result = await prepare();
  expect(result.ready).toBe(true);
  expect(isAppInstalled).toHaveBeenCalledWith('sim', 'custom.WebDriverAgentRunner');
  expect(installApp).toHaveBeenCalledWith('sim', '/mock/WDA.app');
  expect(launchApp).toHaveBeenCalledWith('sim', 'custom.WebDriverAgentRunner', {environment: {USE_PORT: '8201'}});
  expect(result.webDriverAgentUrl).toBe('http://127.0.0.1:8201');
  expect(releaseReservedPort).toHaveBeenCalledWith(8201);
});

test('relaunches an installed, running WDA without reinstalling', async () => {
  isAppInstalled.mockResolvedValue(true);
  listProcesses.mockResolvedValue([{name: 'custom.WebDriverAgentRunner'}]);
  expect((await prepare()).ready).toBe(true);
  expect(installApp).not.toHaveBeenCalled();
  expect(terminateApp).toHaveBeenCalledWith('sim', 'custom.WebDriverAgentRunner');
  expect(terminateApp.mock.invocationCallOrder[0]).toBeLessThan(launchApp.mock.invocationCallOrder[0]);
});

test('keeps an installed WDA of the same version', async () => {
  isAppInstalled.mockResolvedValue(true);
  wdaLibVersions.set('/installed/WDA.app', '17.7.3').set('/mock/WDA.app', '17.7.3');
  const result = await prepare();
  expect(result.ready).toBe(true);
  expect(installApp).not.toHaveBeenCalled();
  expect(result.wda_install.detail).toContain('already installed');
});

test('replaces an installed WDA of another version before launching it', async () => {
  isAppInstalled.mockResolvedValue(true);
  listProcesses.mockResolvedValue([{name: 'custom.WebDriverAgentRunner'}]);
  wdaLibVersions.set('/installed/WDA.app', '16.15.2').set('/mock/WDA.app', '17.7.3');
  const result = await prepare();
  expect(result.ready).toBe(true);
  expect(getAppContainer).toHaveBeenCalledWith('sim', 'custom.WebDriverAgentRunner', 'app');
  expect(installApp).toHaveBeenCalledWith('sim', '/mock/WDA.app');
  expect(terminateApp.mock.invocationCallOrder[0]).toBeLessThan(installApp.mock.invocationCallOrder[0]);
  expect(installApp.mock.invocationCallOrder[0]).toBeLessThan(launchApp.mock.invocationCallOrder[0]);
  expect(result.wda_install.detail).not.toContain('already installed');
});

test('replaces an installed WDA whose version cannot be read', async () => {
  isAppInstalled.mockResolvedValue(true);
  getAppContainer.mockRejectedValue(new Error('no container'));
  wdaLibVersions.set('/mock/WDA.app', '17.7.3');
  expect((await prepare()).ready).toBe(true);
  expect(installApp).toHaveBeenCalledWith('sim', '/mock/WDA.app');
});

test('reinstalls WDA of the same version when a refresh is forced', async () => {
  isAppInstalled.mockResolvedValue(true);
  wdaLibVersions.set('/installed/WDA.app', '17.7.3').set('/mock/WDA.app', '17.7.3');
  expect((await prepare({forceRefreshWda: true})).ready).toBe(true);
  expect(installApp).toHaveBeenCalledWith('sim', '/mock/WDA.app');
});

test('reads simulator architectures through coresim when resolving cached WDA', async () => {
  delete process.env.APPIUM_MCP_WDA_APP_PATH;
  getEnv.mockResolvedValue('  arm64   x86_64\n');
  const result = await prepare();
  expect(result.ready).toBe(true);
  expect(getEnv).toHaveBeenCalledWith('sim', 'SIMULATOR_ARCHS');
  const arch = process.arch === 'x64' ? 'x86_64' : 'arm64';
  expect(result.wdaAppPath).toContain(join(sep, '16.17.7', `extracted-ios-${arch}`, sep));
  expect(downloadWda).not.toHaveBeenCalled();
});

test.each(['', '   \n'])('rejects an empty architecture value (%j)', async (value) => {
  delete process.env.APPIUM_MCP_WDA_APP_PATH;
  getEnv.mockResolvedValue(value);
  const result = await prepare();
  expect(result.ready).toBe(false);
  expect(result.wda_download).toEqual({status: 'failed', detail: 'No architectures reported for simulator sim'});
  expect(installApp).not.toHaveBeenCalled();
});

test('reports native environment lookup errors', async () => {
  delete process.env.APPIUM_MCP_WDA_APP_PATH;
  getEnv.mockRejectedValue(new Error('Simulator unavailable'));
  const result = await prepare();
  expect(result.ready).toBe(false);
  expect(result.wda_download).toEqual({status: 'failed', detail: 'Simulator unavailable'});
  expect(installApp).not.toHaveBeenCalled();
});

test('requests a refreshed tvOS bundle for the target architecture', async () => {
  delete process.env.APPIUM_MCP_WDA_APP_PATH;
  getEnv.mockResolvedValue('x86_64');
  const result = await prepare({forceRefreshWda: true, platform: 'tvos'});
  expect(result.ready).toBe(true);
  expect(downloadWda).toHaveBeenCalledWith(
    expect.stringContaining(join(sep, '16.17.7', 'extracted-tvos-x86_64')),
    'tvos',
    'sim',
    'x86_64',
  );
});
