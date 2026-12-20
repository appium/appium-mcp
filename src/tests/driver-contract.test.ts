import {afterEach, expect, jest, test} from '@jest/globals';
import type {FastMCP} from 'fastmcp';

import {getPageSource, getScreenshot, setValue} from '../command.js';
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
    expect(await getPageSource(android as never)).toBe(web ? 'web' : 'native');
  }
  expect(android.proxyCommand).toHaveBeenCalledTimes(1);
  expect(android.getPageSource).toHaveBeenCalledTimes(2);
});

test.each([new AndroidUiautomator2Driver(), new XCUITestDriver()])(
  'embedded element commands preserve native argument order (%#)',
  async (driver) => {
    await setValue(driver as never, 'element', 'hello');
    await getScreenshot(driver as never, 'element');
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
  const {clearElement} = await import('../command.js');
  const android = new AndroidUiautomator2Driver();
  android.web = true;
  await clearElement(android as never, 'web/field');
  expect(android.proxyCommand).toHaveBeenCalledWith('/element/web%2Ffield/clear', 'POST', {});
});

test('remote context and app commands propagate resolved protocol errors', async () => {
  const {getCurrentContext, setContext, activateApp} = await import('../command.js');
  const fail = async () => ({error: 'invalid session id', message: 'expired'});
  const driver = {getAppiumContext: fail, switchAppiumContext: fail, activateApp: fail} as never;
  await expect(getCurrentContext(driver)).rejects.toThrow('expired');
  await expect(setContext(driver, 'NATIVE_APP')).rejects.toThrow('expired');
  await expect(activateApp(driver, 'example')).rejects.toThrow('expired');
});
