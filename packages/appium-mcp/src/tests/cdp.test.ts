import {afterEach, expect, jest, test} from '@jest/globals';

import {adapterFor} from '../drivers/adapter.js';
import {registerPlatform} from '../drivers/identity.js';
import {runWithToolAdapter} from '../drivers/observation.js';
import type {DriverAdapter} from '../drivers/types.js';
import {capture, Recording} from '../experimental/cdp-recording.js';
import {runCdpBatch} from '../experimental/cdp-runtime.js';
import {generateCdpScript} from '../experimental/cdp-script.js';
import CdpPlugin from '../experimental/cdp.js';
import type {AppiumMcpCore, McpRegistry, ToolCallContext} from '../plugin.js';
import type {SessionInfo} from '../session-store.js';

afterEach(() => {
  jest.restoreAllMocks();
});

function setup() {
  const tools = new Map<string, (args: unknown) => Promise<any>>();
  const sessions = new Map<string, SessionInfo>();
  const plugin = new CdpPlugin();
  plugin.register(
    {
      addTool: (tool) => {
        tools.set(tool.name, tool.execute as (args: unknown) => Promise<any>);
      },
    } as McpRegistry,
    {getSessionInfo: (id = 'one') => sessions.get(id) ?? null} as AppiumMcpCore,
  );
  const run = tools.get('appium_cdp');
  const script = tools.get('appium_cdp_script');
  if (!run || !script) {
    throw new Error('Missing CDP tools');
  }
  return {sessions, run, script, plugin};
}

test('rejects non-local endpoints and unsupported steps before discovery', async () => {
  const fetchSpy = jest.spyOn(globalThis, 'fetch');
  await expect(runCdpBatch('example.org:9222', 'A', [])).rejects.toThrow('Local debuggerAddress');
  const {run} = setup();
  for (const url of ['file:///local', 'https://user:secret@example.org/']) {
    expect((await run({url, steps: [{action: 'buttons'}]})).isError).toBe(true);
  }
  expect((await run({steps: [{action: 'evaluate'}]})).isError).toBe(true);
  expect(fetchSpy).not.toHaveBeenCalled();
});

test('matches the active page, releases its session, records only successes and isolates histories', async () => {
  const {run, script, sessions} = setup();
  const original = globalThis.WebSocket;
  const calls: string[] = [];
  const results: Record<string, unknown> = {
    'Target.getTargets': {
      targetInfos: [
        {type: 'page', targetId: 'other'},
        {type: 'page', targetId: 'A'},
      ],
    },
    'Target.attachToTarget': {sessionId: 'attached'},
    'Accessibility.getFullAXTree': {nodes: [{role: {value: 'button'}, name: {value: 'Private page value'}}]},
    'Target.detachFromTarget': {},
  };
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    onmessage?: (e: {data: string}) => void;
    constructor() {
      queueMicrotask(() => this.onopen?.());
    }
    send(data: string) {
      const {id, method, params, sessionId} = JSON.parse(data);
      calls.push(method);
      if (method === 'Target.attachToTarget') {
        expect(params).toEqual({targetId: 'A', flatten: true});
      }
      if (method === 'Accessibility.getFullAXTree') {
        expect(sessionId).toBe('attached');
      }
      queueMicrotask(() => this.onmessage?.({data: JSON.stringify({id, result: results[method]})}));
    }
    close() {
      calls.push('close');
    }
  }
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => Response.json({webSocketDebuggerUrl: 'ws://localhost:9333/devtools/browser/'}));
  let handle = 'wrong';
  const session = {
    metadata: {automationName: 'Chromium', capabilities: {browserName: 'chrome'}},
    driver: {
      capabilities: {'goog:chromeOptions': {debuggerAddress: 'localhost:9333'}},
      getWindowHandle: async () => handle,
    },
  } as unknown as SessionInfo;
  registerPlatform(session.driver, 'windows');
  sessions.set('one', session);
  sessions.set('two', {...session});
  try {
    const args = {steps: [{action: 'buttons'}]};
    expect((await run(args)).isError).toBe(true);
    expect(calls).toEqual(['Target.getTargets', 'close']);
    expect((await script({action: 'generate'})).isError).toBe(true);
    handle = 'CDwindow-A';
    expect((await run(args)).isError).toBeFalsy();
    expect(calls.slice(-2)).toEqual(['Target.detachFromTarget', 'close']);
    const code = (await script({action: 'generate'})).content[0].text;
    expect(code).toContain('webdriverio');
    expect(code).not.toContain('Private page value');
    expect(code).not.toContain('localhost:9333');
    expect((await script({action: 'generate', sessionId: 'two'})).isError).toBe(true);
    await script({action: 'clear'});
    expect((await script({action: 'generate'})).isError).toBe(true);
  } finally {
    globalThis.WebSocket = original;
  }
});

test('generated Android module safely serializes selectors and closes the Appium session', () => {
  const selector = '[title="a\'b"]';
  const script = generateCdpScript(true, [{steps: [{action: 'text', selector}]}]);
  expect(script).toContain(JSON.stringify(selector));
  expect(script).toContain('const android = true');
  expect(script).toContain('mobile: getChromeCapabilities');
  expect(script).toContain('await client.deleteSession()');
});

test('scopes ordinary tools to one session and commits only successful MCP calls', async () => {
  const {sessions, plugin, script} = setup();
  const session = {
    metadata: {automationName: 'Chromium', capabilities: {browserName: 'chrome'}},
    driver: {
      findElement: async () => ({ELEMENT: 'private-element-id'}),
      elementSendKeys: async () => {},
      elementClick: async () => {},
    },
  } as unknown as SessionInfo;
  sessions.set('one', session);
  const ordinary = adapterFor(session.driver);
  async function call(toolName: string, operation: (adapter: DriverAdapter) => Promise<unknown>, isError = false) {
    const ctx = {
      toolName,
      args: {sessionId: 'one'},
      session: {getSessionInfo: (id: string) => sessions.get(id)},
    } as unknown as ToolCallContext;
    await plugin.beforeCall(ctx);
    await runWithToolAdapter(ctx, async () => {
      await Promise.resolve();
      await operation(adapterFor(session.driver));
    });
    expect(adapterFor(session.driver)).toBe(ordinary);
    await plugin.afterCall(ctx, {isError, content: []});
  }
  await call('appium_find_element', (a) => a.findElement('css selector', '#field'));
  await call('appium_set_value', (a) => a.setValue('private-element-id', 'private-password'));
  await call('appium_gesture', (a) => a.elementClick('private-element-id'), true);
  const code = (await script({action: 'generate'})).content[0].text;
  expect(code).toContain('client.findElement("css selector", "#field")');
  expect(code).toContain('client.elementSendKeys(elementId(match0_0), env.APPIUM_INPUT_1)');
  expect(code).not.toMatch(/private-password|private-element-id|client\.elementClick/);
  await script({action: 'clear'});
  await call('appium_gesture', (a) => a.elementClick('private-element-id'));
  expect((await script({action: 'generate'})).isError).toBe(true);
});

test('preserves indexed elements and context switches between CDP batches', async () => {
  const history = new Recording();
  const base = {
    findElements: async () => [{ELEMENT: 'first'}, {ELEMENT: 'second'}],
    elementClick: async () => {},
    setContext: async () => {},
  } as unknown as DriverAdapter;
  history.entries.push({steps: [{action: 'buttons'}]});
  const find = capture(history, 'appium_find_elements', base);
  await find.adapter.findElements('xpath', '//button');
  find.commit();
  const tap = capture(history, 'appium_gesture', base);
  await tap.adapter.elementClick('second');
  tap.commit();
  for (const name of ['NATIVE_APP', 'CHROMIUM']) {
    const context = capture(history, 'appium_context', base);
    await context.adapter.setContext(name);
    context.commit();
  }
  history.entries.push({steps: [{action: 'text', selector: '#done'}]});
  const code = generateCdpScript(true, history.entries);
  const expected = [
    'print(await cdp(',
    'client.findElements(',
    'client.elementClick(elementId(match1_0[1]))',
    'switchAppiumContext("NATIVE_APP")',
    'switchAppiumContext("CHROMIUM")',
    'print(await cdp(',
  ];
  let offset = 0;
  for (const token of expected) {
    const index = code.indexOf(token, offset);
    expect(index).toBeGreaterThanOrEqual(offset);
    offset = index + token.length;
  }
  expect(code.match(/await remote\(/g)).toHaveLength(1);
  expect(code.match(/client.deleteSession\(/g)).toHaveLength(1);
});
