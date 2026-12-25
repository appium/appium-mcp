import {afterEach, expect, jest, test} from '@jest/globals';
import type {FastMCP} from 'fastmcp';

import {setValue} from '../command.js';
import {adapterFor, deleteDriverSession} from '../drivers/adapter.js';
import {getSessionId, safeDeleteAllSessions, setSession} from '../session-store.js';
import orientation from '../tools/interactions/orientation.js';

class AndroidUiautomator2Driver {
  web = false;
  chromedriver = {};
  isWebContext = () => this.web;
  proxyCommand = jest.fn(async (_path: string, _method: string, _body: unknown) => 'web');
  getPageSource = jest.fn(async () => 'native');
  getOrientation = jest.fn(async () => 'PORTRAIT');
  setValue = jest.fn();
  getElementScreenshot = jest.fn(async (_id: string) => 'android');
  deleteSession = jest.fn();
}

class XCUITestDriver {
  proxyCommand = jest.fn(async (_path: string, _method: string) => 'LANDSCAPE');
  setValue = jest.fn();
  getElementScreenshot = jest.fn(async (_id: string) => 'ios');
  deleteSession = jest.fn();
}

afterEach(async () => {
  await safeDeleteAllSessions();
});

test('the same embedded Android session follows context changes on every command', async () => {
  const android = new AndroidUiautomator2Driver();
  for (const web of [false, true, false]) {
    android.web = web;
    expect(await adapterFor(android as never).getPageSource()).toBe(web ? 'web' : 'native');
  }
  expect(android.proxyCommand).toHaveBeenCalledTimes(1);
  expect(android.getPageSource).toHaveBeenCalledTimes(2);
});

test.each([new AndroidUiautomator2Driver(), new XCUITestDriver()])(
  'embedded element commands preserve native argument order (%#)',
  async (driver) => {
    await setValue(driver as never, 'element', 'hello');
    await adapterFor(driver as never).getScreenshot('element');
    expect(driver.setValue).toHaveBeenCalledWith('hello', 'element');
    expect(driver.getElementScreenshot).toHaveBeenCalledWith('element');
  },
);

test('MCP operations target mixed sessions independently and retain the active default', async () => {
  const addTool = jest.fn();
  orientation({addTool} as unknown as FastMCP);
  const {execute} = addTool.mock.calls[0][0] as {execute(args: object): Promise<unknown>};
  const android = new AndroidUiautomator2Driver();
  const ios = new XCUITestDriver();
  const remote = {
    getOrientation: jest.fn(async () => ({error: 'unknown error', message: 'offline'})),
    deleteSession: jest.fn(),
  };
  await setSession(android as never, 'android');
  await setSession(ios as never, 'ios');
  await setSession(remote as never, 'remote');

  expect(
    await Promise.all([
      execute({action: 'get', sessionId: 'ios'}),
      execute({action: 'get', sessionId: 'android'}),
      execute({action: 'get'}),
    ]),
  ).toEqual([
    {content: [{type: 'text', text: 'Successfully got orientation: LANDSCAPE'}]},
    {content: [{type: 'text', text: 'Successfully got orientation: PORTRAIT'}]},
    {content: [{type: 'text', text: 'Failed to get orientation. err: offline'}], isError: true},
  ]);
  expect(ios.proxyCommand).toHaveBeenCalledWith('/orientation', 'GET');
  expect(android.getOrientation).toHaveBeenCalledTimes(1);
  expect(remote.getOrientation).toHaveBeenCalledTimes(1);
  expect(getSessionId()).toBe('remote');
});

test('Android WebView clears the web element rather than the native view', async () => {
  const android = new AndroidUiautomator2Driver();
  android.web = true;
  await adapterFor(android as never).clearElement('web/field');
  expect(android.proxyCommand).toHaveBeenCalledWith('/element/web%2Ffield/clear', 'POST', {});
});

test('remote context commands preserve string IDs and extract IDs from detailed contexts', async () => {
  const webview = {id: 'WEBVIEW_example', title: 'Example'};
  const driver = adapterFor({
    getAppiumContext: async () => webview,
    getAppiumContexts: async () => ['NATIVE_APP', webview],
  } as never);
  await expect(driver.getCurrentContext()).resolves.toBe(webview.id);
  await expect(driver.getContexts()).resolves.toEqual(['NATIVE_APP', webview.id]);
});

test('remote context and app commands propagate resolved protocol errors', async () => {
  const fail = async () => ({error: 'invalid session id', message: 'expired'});
  const driver = {getAppiumContext: fail, switchAppiumContext: fail, activateApp: fail} as never;
  await expect(adapterFor(driver).getCurrentContext()).rejects.toThrow('expired');
  await expect(adapterFor(driver).setContext('NATIVE_APP')).rejects.toThrow('expired');
  await expect(adapterFor(driver).activateApp('example')).rejects.toThrow('expired');
});

test('only session commands inspect nested WebDriver errors', async () => {
  const data = {value: {error: 'invalid session id', message: 'gone'}};
  const driver = {executeScript: async () => data, deleteSession: async () => data} as never;
  await expect(adapterFor(driver).execute('example', {})).resolves.toBe(data);
  await expect(deleteDriverSession(driver)).resolves.toBeUndefined();
  const rejecting = {
    deleteSession: async () => {
      throw data;
    },
  } as never;
  await expect(deleteDriverSession(rejecting)).resolves.toBeUndefined();
});

test('a protocol code takes precedence over a misleading name or message', async () => {
  const err = Object.assign(new Error('invalid session id'), {name: 'invalid session id', error: 'unknown command'});
  const driver = {
    deleteSession: async () => {
      throw err;
    },
  } as never;
  await expect(deleteDriverSession(driver)).rejects.toBe(err);
});
