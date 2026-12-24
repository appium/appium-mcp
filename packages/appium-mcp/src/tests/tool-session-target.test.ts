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

  const result = await register(app)({action: 'uninstall', name: 'org.example.editor'});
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

test('evidence follows the driver selected at the start of a request', async () => {
  const {default: find} = await import('../tools/interactions/find.js');
  await setSession({sessionId: 'b'} as never, 'b', {platformName: 'iOS'});
  await setSession({sessionId: 'a', findElement: async () => ({ELEMENT: 'item'})} as never, 'a', {
    platformName: 'Android',
  });
  const previous = process.env.APPIUM_MCP_EVIDENCE;
  process.env.APPIUM_MCP_EVIDENCE = 'true';
  try {
    const request = register(find)({strategy: 'id', selector: 'item'});
    setActiveSession('b');
    const result = await request;
    expect(JSON.stringify(result)).toContain('Android');
    expect(JSON.stringify(result)).not.toContain('iOS');
  } finally {
    if (previous === undefined) {
      delete process.env.APPIUM_MCP_EVIDENCE;
    } else {
      process.env.APPIUM_MCP_EVIDENCE = previous;
    }
  }
});

test.each([
  [{action: 'activate'}, 'activate: failed to resolve app id: Either id or name must be provided'],
  [
    {action: 'activate', name: 'Notes'},
    "activate: failed to resolve app id: No active driver session for session 'missing'.",
  ],
  [
    {action: 'deep_link', url: 'app://notes', name: 'Notes'},
    "deep_link: failed to resolve app by name: No active driver session for session 'missing'.",
  ],
] as const)('keeps app lookup errors for an unavailable session (%#)', async (args, message) => {
  const result = await register(app)({...args, sessionId: 'missing'});
  expect(result).toMatchObject({isError: true, content: [{type: 'text', text: expect.stringContaining(message)}]});
});

test.each(['clear', 'uninstall'])('%s refuses partial and ambiguous names but honors explicit id', async (action) => {
  const executeScript = jest.fn(async (cmd: string, _params: unknown[]) =>
    cmd === 'mobile: listApps' ? ['com.example.keynotes.pro'] : true,
  );
  const activateApp = jest.fn(async (_id: string) => {});
  await setSession({isAndroid: true, executeScript, activateApp} as never, 'android');
  const run = register(app);
  expect((await run({action, name: 'Notes'})).isError).toBe(true);
  expect(executeScript).toHaveBeenCalledTimes(1);
  expect((await run({action: 'activate', name: 'Notes'})).isError).toBeFalsy();
  expect(activateApp).toHaveBeenCalledWith('com.example.keynotes.pro');
  const explicit = await run({action, id: 'org.other', name: 'Notes'});
  expect(explicit.isError).toBeFalsy();
  expect(JSON.stringify(explicit)).toContain('org.other');
  const apps = {'org.notes': {CFBundleDisplayName: 'Notes Backup'}, 'org.other': {CFBundleDisplayName: 'Notes Backup'}};
  const ios = jest.fn(async (cmd: string, _params: unknown[]) => (cmd === 'mobile: listApps' ? apps : true));
  await setSession({isIOS: true, executeScript: ios} as never, 'ios');
  expect((await run({action, name: 'Notes Backup'})).isError).toBe(true);
  expect(ios).toHaveBeenCalledTimes(2);
});

test('iOS clear requires a full display name', async () => {
  const executeScript = jest.fn(async (cmd: string, _params: unknown[]) =>
    cmd === 'mobile: listApps' ? {'org.notes': {CFBundleDisplayName: 'Notes Backup'}} : true,
  );
  await setSession({isIOS: true, executeScript} as never, 'ios');
  const run = register(app);
  expect((await run({action: 'clear', name: 'Notes'})).isError).toBe(true);
  expect(executeScript).toHaveBeenCalledTimes(2);
  const result = await run({action: 'clear', name: 'notes backup'});
  expect(result.isError).toBeFalsy();
  expect(JSON.stringify(result)).toContain('org.notes');
  expect(executeScript).toHaveBeenCalledWith('mobile: clearApp', [{bundleId: 'org.notes'}]);
});
