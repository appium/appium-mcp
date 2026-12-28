import {join, resolve, sep} from 'node:path';

import {afterEach, beforeEach, expect, jest, test} from '@jest/globals';

const getEnv = jest.fn<(udid: string, name: string) => Promise<string>>();
const downloadWda = jest.fn<(...args: any[]) => Promise<string>>();
jest.unstable_mockModule('../../../tools/ios/download-wda.js', () => ({downloadWda, wdaVersion: '16.17.7'}));

const boot = jest.fn<(udid: string) => Promise<void>>();
const waitForBoot = jest.fn<(udid: string, options: {timeoutMs: number}) => Promise<void>>();
const hasAccess = jest.fn<(path: string) => Promise<boolean>>();
jest.unstable_mockModule('@appium/coresim', () => ({
  NativeSimctl: class {
    getEnv = getEnv;
    bootDevice = boot;
    waitForBoot = waitForBoot;
  },
}));
const listSimulators = jest.fn<() => Promise<any[]>>();

jest.unstable_mockModule('../../../logger.js', () => ({
  log: {info: jest.fn(), warn: jest.fn(), error: jest.fn()},
}));

jest.unstable_mockModule('../../../devicemanager/ios-manager.js', () => ({
  IOSManager: {getInstance: () => ({listSimulators})},
}));
jest.unstable_mockModule('../../../session/resolve.js', () => ({resolveSessionDriver: jest.fn()}));
jest.unstable_mockModule('@appium/support', () => ({fs: {hasAccess}}));
const {default: register} = await import('../../../tools/ios/prepare-ios-simulator.js');
let execute: (args: any) => Promise<any>;
register({
  addTool: (tool: any) => {
    execute = (args) => tool.execute(tool.parameters.parse(args));
  },
} as any);
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
const originalWdaPath = process.env.APPIUM_MCP_WDA_APP_PATH;

beforeEach(() => {
  jest.clearAllMocks();
  getEnv.mockResolvedValue('arm64');
  Object.defineProperty(process, 'platform', {value: 'darwin'});
  process.env.APPIUM_MCP_WDA_APP_PATH = '/mock/WDA.app';
  listSimulators.mockResolvedValue([{name: 'iPhone', udid: 'sim', state: 'Shutdown', platform: '17.0'}]);
  boot.mockResolvedValue();
  waitForBoot.mockResolvedValue();
  hasAccess.mockResolvedValue(true);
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
  const result = await prepare({skipWda: true});
  expect(result.ready).toBe(true);
  expect(result.capabilitiesHint).toBeUndefined();
  expect(hasAccess).not.toHaveBeenCalled();
  expect(downloadWda).not.toHaveBeenCalled();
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

test('does not resolve WDA for a missing simulator', async () => {
  listSimulators.mockResolvedValue([]);
  const result = await prepare();
  expect(result.ready).toBe(false);
  expect(result.boot.status).toBe('failed');
  expect(result.capabilitiesHint).toBeUndefined();
  expect(hasAccess).not.toHaveBeenCalled();
});

test('reports boot monitor failure without proceeding to WDA', async () => {
  waitForBoot.mockRejectedValue(new Error('boot timed out'));
  const result = await prepare();
  expect(result.ready).toBe(false);
  expect(result.boot).toEqual({status: 'failed', detail: 'boot timed out'});
  expect(result.capabilitiesHint).toBeUndefined();
});

test.each(['16.4', '17.0'])(
  'prepares WDA on iOS %s and leaves runtime checks and launch to XCUITest',
  async (platform) => {
    listSimulators.mockResolvedValue([{name: 'iPhone', udid: 'sim', state: 'Booted', platform}]);
    const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected HTTP request'));
    const result = await prepare({forceRefreshWda: true});
    expect(result.ready).toBe(true);
    expect(result.wda_install.status).toBe('skipped');
    expect(result.capabilitiesHint).toEqual({
      'appium:udid': 'sim',
      'appium:usePreinstalledWDA': true,
      'appium:prebuiltWDAPath': resolve('/mock/WDA.app'),
    });
    expect(result.webDriverAgentUrl).toBeUndefined();
    expect(result.wdaLocalPort).toBeUndefined();
    expect(getEnv).not.toHaveBeenCalled();
    expect(downloadWda).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  },
);

test('does not hand off an incomplete local bundle', async () => {
  hasAccess.mockResolvedValue(false);
  const result = await prepare();
  expect(result.ready).toBe(false);
  expect(result.wda_download.status).toBe('failed');
  expect(result.capabilitiesHint).toBeUndefined();
  expect(downloadWda).not.toHaveBeenCalled();
});

test('does not hand off a failed download', async () => {
  delete process.env.APPIUM_MCP_WDA_APP_PATH;
  hasAccess.mockResolvedValue(false);
  downloadWda.mockRejectedValueOnce(new Error('download failed'));
  const result = await prepare();
  expect(result.ready).toBe(false);
  expect(result.wda_download).toEqual({status: 'failed', detail: 'download failed'});
  expect(result.capabilitiesHint).toBeUndefined();
});

test('reads simulator architectures through coresim when resolving cached WDA', async () => {
  delete process.env.APPIUM_MCP_WDA_APP_PATH;
  getEnv.mockResolvedValue('  arm64   x86_64\n');
  const result = await prepare();
  expect(result.ready).toBe(true);
  expect(result.capabilitiesHint['appium:prebuiltWDAPath']).toBe(result.wdaAppPath);
  expect(result.wda_download.status).toBe('skipped');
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
  expect(result.capabilitiesHint).toBeUndefined();
});

test('reports native environment lookup errors', async () => {
  delete process.env.APPIUM_MCP_WDA_APP_PATH;
  getEnv.mockRejectedValue(new Error('Simulator unavailable'));
  const result = await prepare();
  expect(result.ready).toBe(false);
  expect(result.wda_download).toEqual({status: 'failed', detail: 'Simulator unavailable'});
  expect(result.capabilitiesHint).toBeUndefined();
});

test('requests a refreshed tvOS bundle for the target architecture', async () => {
  delete process.env.APPIUM_MCP_WDA_APP_PATH;
  getEnv.mockResolvedValue('x86_64');
  const app = '/cache/WebDriverAgentRunner_tvOS-Runner.app';
  downloadWda.mockResolvedValueOnce(app);
  const result = await prepare({forceRefreshWda: true, platform: 'tvos'});
  expect(result.ready).toBe(true);
  expect(result.wda_download.status).toBe('completed');
  expect(result.capabilitiesHint).toEqual({
    platformName: 'tvOS',
    'appium:udid': 'sim',
    'appium:usePreinstalledWDA': true,
    'appium:prebuiltWDAPath': app,
  });
  expect(downloadWda).toHaveBeenCalledWith(
    expect.stringContaining(join(sep, '16.17.7', 'extracted-tvos-x86_64')),
    'tvos',
    'sim',
    'x86_64',
  );
});
