import {expect, jest, test} from '@jest/globals';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {ToolListChangedNotificationSchema} from '@modelcontextprotocol/sdk/types.js';

import AgentFocusedPlugin from '../experimental/agent-focused.js';
import AgentRefsPlugin from '../experimental/agent-refs.js';
import {selectAgentTools} from '../experimental/agent-tools.js';
import AgentTracePlugin from '../experimental/agent-trace.js';
import type {AppiumMcpPlugin} from '../plugin.js';

// Device discovery is outside this catalog. Avoid loading the USB driver and its
// CommonJS dependencies against Jest's ESM support mock on Node 22.
jest.unstable_mockModule('appium-ios-device', () => ({utilities: {getConnectedDevices: jest.fn()}}));
const {createAppiumMcpServer} = await import('../create-server.js');

const {createAgentServer} = await import('../experimental/agent-server.js');
const {default: AgentAutoPlugin} = await import('../experimental/agent-auto.js');
const refsTools = ['appium_agent_actions', 'appium_agent_scroll', 'appium_agent_snapshot', 'appium_session_management'];

test.each(['refs', 'auto'] as const)(
  '%s starts with all four Refs tools and restores them after Focused',
  async (mode) => {
    const server = await createAgentServer({mode});
    const client = new Client({name: 'agent-host', version: '1'});
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(ct), server.connect(st)]);
    const names = async () => (await client.listTools()).tools.map(({name}) => name).sort();
    try {
      expect(await names()).toEqual(refsTools);
      const sessions = await client.callTool({name: 'appium_session_management', arguments: {action: 'list'}});
      expect(sessions.isError).not.toBe(true);
      server.setMode('focused');
      expect(await names()).toHaveLength(14);
      server.setMode(mode);
      expect(await names()).toEqual(refsTools);
    } finally {
      await client.close();
    }
  },
);

test.each([false, true])('standalone Auto expands once and preserves policy (restricted: %s)', async (restricted) => {
  const {setSession, safeDeleteSession} = await import('../session-store.js');
  const driver = {
    getAppiumContext: async () => 'NATIVE_APP',
    getPageSource: async () => '<app><node class="android.widget.Button" text="Continue"/></app>',
    deleteSession: async () => {},
  };
  const server = await createAppiumMcpServer({
    plugins: [new AgentAutoPlugin()],
    policy: restricted ? {allowTools: [/^appium_agent_snapshot$/, /^appium_alert$/]} : undefined,
  });
  const client = new Client({name: 'standalone-auto', version: '1'});
  const changed = jest.fn();
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    changed();
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(ct), server.connect(st)]);
  const names = async () => (await client.listTools()).tools.map(({name}) => name).sort();
  await setSession(driver as never, 'cli-auto');
  try {
    const initial = restricted ? ['appium_agent_snapshot'] : refsTools;
    expect(await names()).toEqual(initial);
    await expect(client.callTool({name: 'appium_alert', arguments: {}})).rejects.toThrow(/unknown tool/i);
    for (let i = 1; i <= 4; i++) {
      const result = await client.callTool({name: 'appium_agent_snapshot', arguments: {}});
      expect(result.isError).not.toBe(true);
      const visible = await names();
      if (i < 3) {
        expect(visible).toEqual(initial);
        expect(changed).not.toHaveBeenCalled();
      } else {
        expect(changed).toHaveBeenCalledTimes(1);
        expect(visible).toHaveLength(restricted ? 2 : 14);
        expect(visible).toEqual(expect.arrayContaining([...initial, 'appium_alert']));
      }
    }
  } finally {
    await client.close();
    await safeDeleteSession('cli-auto');
  }
});

test('Auto rejects conflicting UI profiles in either order', async () => {
  for (const plugins of [
    [new AgentAutoPlugin(), new AgentRefsPlugin()],
    [new AgentFocusedPlugin(), new AgentAutoPlugin()],
  ]) {
    await expect(createAppiumMcpServer({plugins})).rejects.toThrow('Use only one agent profile');
  }
});

test('standalone Refs exposes session management and three UI tools', async () => {
  const server = await createAppiumMcpServer({plugins: [new AgentRefsPlugin()]});
  const client = new Client({name: 'standalone-refs', version: '1'});
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(ct), server.connect(st)]);
  try {
    const {tools} = await client.listTools();
    expect(tools.map(({name}) => name).sort()).toEqual(refsTools);
    expect(selectAgentTools(tools, 'refs')).toEqual(tools);
    expect(client.getInstructions()).toContain('Use only appium_agent_snapshot');
    const sessions = await client.callTool({name: 'appium_session_management', arguments: {action: 'list'}});
    expect(sessions.isError).not.toBe(true);
    expect(sessions.content).toContainEqual({type: 'text', text: 'No active sessions found.'});
    await expect(client.callTool({name: 'appium_gesture', arguments: {}})).rejects.toThrow(/unknown tool/i);
  } finally {
    await client.close();
  }
});

test('the host can select both UI profiles from the runner catalog without exposing trace tools', async () => {
  async function discover(plugin?: AppiumMcpPlugin) {
    const server = await createAppiumMcpServer({plugins: plugin ? [plugin] : []});
    const client = new Client({name: 'agent-catalog', version: '1'});
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(ct), server.connect(st)]);
    try {
      return (await client.listTools()).tools;
    } finally {
      await client.close();
    }
  }
  const names = (tools: {name: string}[]) => tools.map(({name}) => name).sort();
  const refs = names(await discover(new AgentRefsPlugin()));
  const focused = names(await discover(new AgentFocusedPlugin()));
  const standard = names(await discover());
  const trace = await discover(new AgentTracePlugin());
  expect(focused).toHaveLength(14);
  expect(focused).toContain('appium_mobile_press_key');
  expect(refs).not.toContain('appium_mobile_press_key');
  expect(focused).toEqual(expect.arrayContaining(refs));
  const ui = refs.filter((name) => name !== 'appium_session_management');
  expect(names(trace)).toEqual(
    [...standard, ...ui, 'appium_agent_failure', 'appium_agent_history', 'appium_agent_record'].sort(),
  );
  expect(names(selectAgentTools(trace, 'focused'))).toEqual(focused);
  expect(names(selectAgentTools(trace, 'refs'))).toEqual(refs);
  expect(names(selectAgentTools(trace, 'off'))).toEqual(standard);
});
