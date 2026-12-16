import {expect, jest, test} from '@jest/globals';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {ToolListChangedNotificationSchema} from '@modelcontextprotocol/sdk/types.js';
import type {FastMCP} from 'fastmcp';

import type {AgentServer} from '../experimental/agent-server.js';

jest.unstable_mockModule('../resources/index.js', () => ({default: () => {}}));
jest.unstable_mockModule('../tools/index.js', () => ({
  default: (server: FastMCP) => server.addTool({name: 'appium_alert', description: 'Alert', execute: async () => 'ok'}),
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
  expect(() => server.setMode('unknown' as never)).toThrow('Unknown agent mode');
  const {client, names} = await connect(server);
  try {
    expect((await names()).sort()).toEqual(['appium_agent_actions', 'appium_agent_scroll', 'appium_agent_snapshot']);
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
    server.setMode('interaction');
    server.setMode('focused');
    expect(await names()).toEqual(['appium_alert']);
    expect(changed).not.toHaveBeenCalled();
  } finally {
    await client.close();
  }
});
