import {expect, jest, test} from '@jest/globals';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';

import AgentCompactPlugin from '../experimental/agent-compact.js';
import AgentFocusedPlugin from '../experimental/agent-focused.js';
import AgentRefsPlugin from '../experimental/agent-refs.js';
import {selectAgentTools} from '../experimental/agent-tools.js';
import AgentTracePlugin from '../experimental/agent-trace.js';

// Device discovery is outside this catalog. Avoid loading the USB driver and its
// CommonJS dependencies against Jest's ESM support mock on Node 22.
jest.unstable_mockModule('appium-ios-device', () => ({utilities: {getConnectedDevices: jest.fn()}}));
const {createAppiumMcpServer} = await import('../create-server.js');

test('standalone Refs adds session management without exposing other UI tools', async () => {
  const server = await createAppiumMcpServer({plugins: [new AgentRefsPlugin()]});
  const client = new Client({name: 'standalone-refs', version: '1'});
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(ct), server.connect(st)]);
  try {
    const {tools} = await client.listTools();
    const refs = ['appium_agent_actions', 'appium_agent_scroll', 'appium_agent_snapshot'];
    expect(tools.map(({name}) => name).sort()).toEqual([...refs, 'appium_session_management']);
    expect(
      selectAgentTools(tools, 'refs')
        .map(({name}) => name)
        .sort(),
    ).toEqual(refs);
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
  async function discover(plugin: AgentCompactPlugin) {
    const server = await createAppiumMcpServer({plugins: [plugin]});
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
  const compact = names(await discover(new AgentCompactPlugin()));
  const trace = await discover(new AgentTracePlugin());
  expect(focused).toHaveLength(13);
  expect(focused).toEqual(expect.arrayContaining(refs));
  expect(compact).toEqual(expect.arrayContaining(focused));
  expect(names(trace)).toEqual(
    [...compact, 'appium_agent_failure', 'appium_agent_history', 'appium_agent_record'].sort(),
  );
  expect(names(selectAgentTools(trace, 'focused'))).toEqual(focused);
  const ui = refs.filter((name) => name !== 'appium_session_management');
  expect(names(selectAgentTools(trace, 'refs'))).toEqual(ui);
  expect(names(selectAgentTools(trace, 'off'))).toEqual(compact.filter((name) => !ui.includes(name)));
});
