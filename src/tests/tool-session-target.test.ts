import {expect, jest, test} from '@jest/globals';
import type {FastMCP} from 'fastmcp';

import {getCurrentContext, setActiveSession, setSession} from '../session-store.js';
import app from '../tools/app-management/app.js';
import context from '../tools/context/context.js';

function register(tool: (server: FastMCP) => void) {
  const addTool = jest.fn();
  tool({addTool} as unknown as FastMCP);
  return (addTool.mock.calls[0][0] as {execute(args: object): Promise<{isError?: boolean}>}).execute;
}

test('app name lookup and removal stay on the same device when selection changes', async () => {
  const first = jest.fn(async (command: string, _params: unknown[]) => {
    if (command === 'mobile: listApps') {
      setActiveSession('second');
      return ['org.example.editor'];
    }
    return true;
  });
  const second = jest.fn(async () => true);
  await setSession({isAndroid: true, executeScript: second} as never, 'second');
  await setSession({isAndroid: true, executeScript: first} as never, 'first');

  const result = await register(app)({action: 'uninstall', name: 'editor'});
  expect(result.isError).toBeFalsy();
  expect(second).not.toHaveBeenCalled();
  expect(first).toHaveBeenCalledWith('mobile: removeApp', [{appId: 'org.example.editor', keepData: false}]);
});

test('context discovery updates only the session that answered', async () => {
  await setSession({} as never, 'other');
  await setSession(
    {
      getAppiumContext: async () => 'WEBVIEW_example',
      getAppiumContexts: async () => {
        setActiveSession('other');
        return ['NATIVE_APP', 'WEBVIEW_example'];
      },
    } as never,
    'queried',
  );

  const result = await register(context)({action: 'list'});
  expect(result.isError).toBeFalsy();
  expect(getCurrentContext('other')).toBe('NATIVE_APP');
  expect(getCurrentContext('queried')).toBe('WEBVIEW_example');
});

test('late context results cannot update a replacement with the same id', async () => {
  await setSession(
    {
      getAppiumContext: async () => 'WEBVIEW_old',
      getAppiumContexts: async () => {
        await setSession({} as never, 'replacement');
        return ['WEBVIEW_old'];
      },
    } as never,
    'replacement',
  );
  await register(context)({action: 'list', sessionId: 'replacement'});
  expect(getCurrentContext('replacement')).toBe('NATIVE_APP');
});

test('a replacement client cannot receive commands or cached names from an older lookup', async () => {
  const replacement = {isAndroid: true, executeScript: jest.fn(async () => ['org.new.editor'])};
  const original = {
    isAndroid: true,
    executeScript: jest.fn(async (cmd: string, _args: unknown[]) => {
      if (cmd === 'mobile: listApps') {
        await setSession(replacement as never, 'shared');
        return ['org.old.editor'];
      }
      return true;
    }),
  };
  await setSession(original as never, 'shared');
  const execute = register(app);
  await execute({action: 'is_installed', name: 'editor', sessionId: 'shared'});
  expect(replacement.executeScript).not.toHaveBeenCalled();
  expect(original.executeScript).toHaveBeenCalledWith('mobile: isAppInstalled', [{appId: 'org.old.editor'}]);
  await execute({action: 'is_installed', name: 'editor', sessionId: 'shared'});
  expect(replacement.executeScript.mock.calls).toContainEqual(['mobile: isAppInstalled', [{appId: 'org.new.editor'}]]);
});
