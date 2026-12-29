import {expect, jest, test} from '@jest/globals';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {ToolListChangedNotificationSchema} from '@modelcontextprotocol/sdk/types.js';
import type {FastMCP} from 'fastmcp';

import type {AgentServer} from '../experimental/agent-server.js';

jest.unstable_mockModule('../resources/index.js', () => ({default: () => {}}));
jest.unstable_mockModule('../tools/index.js', () => ({
  default: (server: FastMCP) => {
    server.addTool({name: 'appium_alert', description: 'Alert', execute: async () => 'ok'});
    server.addTool({name: 'appium_session_management', description: 'Sessions', execute: async () => 'ok'});
  },
}));
const {createAgentServer} = await import('../experimental/agent-server.js');

async function connect(server: AgentServer, auth?: Record<string, unknown>) {
  const client = new Client({name: 'agent-mode-test', version: '1'});
  const changed = jest.fn();
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    changed();
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(ct), server.connect(st, auth)]);
  const names = async () => (await client.listTools()).tools.map(({name}) => name);
  return {client, names, changed};
}

test('host switches discovery and dispatch for all clients without losing policy or duplicating hooks', async () => {
  const beforeCall = jest.fn(async () => {});
  const server = await createAgentServer({
    policy: {allowTools: [/^appium_agent_snapshot$/, /^appium_alert$/, /^custom$/]},
    plugins: [
      {
        name: 'custom',
        version: '1',
        beforeCall,
        register(registry) {
          registry.addTool({name: 'custom', description: 'Test tool', execute: async () => 'ok'});
        },
      },
    ],
  });
  const a = await connect(server);
  const b = await connect(server);
  try {
    const off = ['appium_alert', 'custom'];
    expect(await a.names()).toEqual(off);
    expect(a.client.getServerCapabilities()?.tools?.listChanged).toBe(true);
    server.setMode('refs');
    for (const {client, names, changed} of [a, b]) {
      expect(await names()).toEqual(['appium_agent_snapshot']);
      expect(changed).toHaveBeenCalledTimes(1);
      changed.mockClear();
      await expect(client.callTool({name: 'custom', arguments: {}})).rejects.toThrow(/unknown tool/i);
    }
    expect(beforeCall).not.toHaveBeenCalled();
    server.setMode('refs');
    expect(await b.names()).toEqual(['appium_agent_snapshot']);
    expect(b.changed).not.toHaveBeenCalled();
    server.setMode('focused');
    expect(await a.names()).toEqual(['appium_alert', 'appium_agent_snapshot']);
    server.setMode('off');
    expect(await a.names()).toEqual(off);
    expect(await b.names()).toEqual(off);
    expect(a.changed).toHaveBeenCalledTimes(2);
    expect(b.changed).toHaveBeenCalledTimes(2);
    await expect(a.client.callTool({name: 'appium_agent_snapshot', arguments: {}})).rejects.toThrow(/unknown tool/i);
    expect(await b.client.callTool({name: 'custom', arguments: {}})).toMatchObject({content: [{text: 'ok'}]});
    expect(beforeCall).toHaveBeenCalledTimes(1);
  } finally {
    await Promise.all([a.client.close(), b.client.close()]);
  }
});

test('a blocked selection leaves the previous catalog intact for new connections', async () => {
  const server = await createAgentServer({policy: {allowTools: [/^appium_alert$/]}});
  expect(() => server.setMode('refs')).toThrow('No tools');
  const {client, names} = await connect(server);
  try {
    expect(await names()).toEqual(['appium_alert']);
  } finally {
    await client.close();
  }
});

test('a late client sees the live catalog and an invalid mode cannot expand it', async () => {
  const server = await createAgentServer({mode: 'focused'});
  server.setMode('refs');
  expect(() => server.setMode('interaction' as never)).toThrow('Unknown agent mode');
  const {client, names} = await connect(server);
  try {
    expect((await names()).sort()).toEqual([
      'appium_agent_actions',
      'appium_agent_scroll',
      'appium_agent_snapshot',
      'appium_agent_tap_sequence',
      'appium_session_management',
    ]);
  } finally {
    await client.close();
  }
});

test('switching back preserves each client’s access checks and host instructions', async () => {
  const server = await createAgentServer({
    additionalInstructions: 'Use the test device.',
    plugins: [
      {
        name: 'restricted',
        version: '1',
        register(registry) {
          registry.addTool({
            name: 'restricted',
            description: 'Restricted tool',
            canAccess: (auth) => auth?.allowed === true,
            execute: async () => 'ok',
          });
        },
      },
    ],
  });
  const allowed = await connect(server, {allowed: true});
  const denied = await connect(server, {allowed: false});
  const restricted = {name: 'restricted', arguments: {}};
  try {
    expect(allowed.client.getInstructions()).toMatch(/Use the test device\.$/);
    expect(await allowed.names()).toContain('restricted');
    expect(await denied.names()).not.toContain('restricted');
    server.setMode('refs');
    await expect(allowed.client.callTool(restricted)).rejects.toThrow(/unknown tool/i);
    server.setMode('off');
    expect(await allowed.names()).toContain('restricted');
    expect(await denied.names()).not.toContain('restricted');
    await expect(denied.client.callTool(restricted)).rejects.toThrow(/unknown tool/i);
    expect(await allowed.client.callTool(restricted)).toMatchObject({content: [{text: 'ok'}]});
  } finally {
    await Promise.all([allowed.client.close(), denied.client.close()]);
  }
});

test('switching between identical selections after policy filtering sends no notification', async () => {
  const server = await createAgentServer({policy: {allowTools: [/^appium_alert$/]}});
  const {client, names, changed} = await connect(server);
  try {
    server.setMode('focused');
    server.setMode('off');
    expect(await names()).toEqual(['appium_alert']);
    expect(changed).not.toHaveBeenCalled();
  } finally {
    await client.close();
  }
});

test('auto expands once for three identical reads or an empty screen, respects policy and can be re-armed', async () => {
  const {setSession, safeDeleteSession} = await import('../session-store.js');
  const source = jest.fn(async () => '<app><node class="android.widget.Button" text="Continue"/></app>');
  const driver = {getAppiumContext: async () => 'NATIVE_APP', getPageSource: source, deleteSession: async () => {}};
  await setSession(driver as never, 'auto-test');
  const server = await createAgentServer({
    mode: 'auto',
    policy: {allowTools: [/^appium_agent_snapshot$/, /^appium_alert$/]},
  });
  const {client, names, changed} = await connect(server);
  const read = async () => {
    const result = await client.callTool({name: 'appium_agent_snapshot', arguments: {}});
    expect(result.isError).not.toBe(true);
  };
  try {
    await read();
    server.setMode('auto');
    await read();
    expect(await names()).toEqual(['appium_agent_snapshot']);
    expect(changed).not.toHaveBeenCalled();
    await read();
    expect(await names()).toEqual(['appium_agent_snapshot']);
    await read();
    expect(await names()).toEqual(['appium_alert', 'appium_agent_snapshot']);
    expect(changed).toHaveBeenCalledTimes(1);
    source.mockResolvedValue('<app/>');
    server.setMode('refs');
    await read();
    expect(await names()).toEqual(['appium_agent_snapshot']);
    server.setMode('auto');
    await read();
    expect(await names()).toEqual(['appium_alert', 'appium_agent_snapshot']);
    server.setMode('off');
    expect(await names()).toEqual(['appium_alert']);
  } finally {
    await client.close();
    await safeDeleteSession('auto-test');
  }
});

test('auto keeps reads separate across sessions and expands on a missed scroll target', async () => {
  const {setSession, safeDeleteSession} = await import('../session-store.js');
  const node = {type: 'Button', label: 'Item', isEnabled: true, isVisible: true};
  const driver = {
    getAppiumContext: async () => 'NATIVE_APP',
    executeScript: async () => node,
    deleteSession: async () => {},
  };
  for (const id of ['one', 'two']) {
    await setSession(driver as never, id, {automationName: 'XCUITest'});
  }
  const server = await createAgentServer({mode: 'auto'});
  const {client, names} = await connect(server);
  try {
    const read = async (sessionId: string) => {
      const result = await client.callTool({name: 'appium_agent_snapshot', arguments: {sessionId}});
      const [item] = result.content as {text: string}[];
      return JSON.parse(item.text).snapshot;
    };
    await read('one');
    const snapshot = await read('two');
    expect(await names()).not.toContain('appium_alert');
    const scroll = await client.callTool({
      name: 'appium_agent_scroll',
      arguments: {sessionId: 'two', snapshot, direction: 'down', untilLabel: 'Missing'},
    });
    expect(scroll.isError).not.toBe(true);
    expect(await names()).toContain('appium_alert');
    expect(await names()).toContain('appium_agent_actions');
  } finally {
    await client.close();
    await safeDeleteSession('one');
    await safeDeleteSession('two');
  }
});

test('auto expands only after the same live target fails twice across fresh snapshots', async () => {
  const {setSession, safeDeleteSession} = await import('../session-store.js');
  const driver = {
    getAppiumContext: async () => 'NATIVE_APP',
    getPageSource: async () =>
      '<app><node class="android.widget.Button" text="A"/><node class="android.widget.Button" text="B"/></app>',
    findElements: async () => [],
    elementClick: jest.fn(),
    deleteSession: async () => {},
  };
  await setSession(driver as never, 'missing');
  const server = await createAgentServer({mode: 'auto'});
  const {client, names} = await connect(server);
  try {
    for (const ref of [0, 1, 1]) {
      expect(await names()).not.toContain('appium_alert');
      const result = await client.callTool({name: 'appium_agent_snapshot', arguments: {}});
      const [item] = result.content as {text: string}[];
      const {snapshot} = JSON.parse(item.text);
      const action = await client.callTool({
        name: 'appium_agent_actions',
        arguments: {snapshot, steps: [{action: 'tap', ref}]},
      });
      expect(action.isError).toBe(true);
    }
    expect(driver.elementClick).not.toHaveBeenCalled();
    expect(await names()).toContain('appium_alert');
  } finally {
    await client.close();
    await safeDeleteSession('missing');
  }
});
