import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {ToolListChangedNotificationSchema} from '@modelcontextprotocol/sdk/types.js';
import {encode} from 'gpt-tokenizer/encoding/o200k_base';

import {selectAgentTools} from '../../packages/appium-mcp/dist/experimental/agent-tools.js';
import {snapshotResponse} from '../../packages/appium-mcp/dist/experimental/observation.js';

async function listTools(root, plugin) {
  const client = new Client({name: 'catalog-size', version: '1'});
  const transport = new StdioClientTransport({
    command: process.execPath,
    cwd: existsSync(resolve(root, 'packages/appium-mcp')) ? resolve(root, 'packages/appium-mcp') : resolve(root),
    args: ['dist/index.js', ...(plugin ? ['--plugin', './dist/experimental/' + plugin + '.js'] : [])],
    env: {NO_UI: 'true', APPIUM_MCP_EVIDENCE: 'false', APPIUM_MCP_OTEL_ENABLED: 'false'},
    stderr: 'ignore',
  });
  try {
    await client.connect(transport);
    const tools = [];
    let cursor;
    do {
      const page = await client.listTools({cursor});
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  } finally {
    await client.close();
  }
}

function catalogMetrics(tools) {
  const agentTools = tools.filter((tool) => tool.name.startsWith('appium_agent_'));
  return {
    tools: tools.length,
    agentTools: agentTools.length,
    tokens: encode(JSON.stringify(tools)).length,
    agentTokens: agentTools.length ? encode(JSON.stringify(agentTools)).length : 0,
  };
}

async function catalog(root, plugin) {
  const metrics = catalogMetrics(await listTools(root, plugin));
  assert.equal(metrics.agentTools > 0, Boolean(plugin));
  return metrics;
}

// Exercise clients that fetch the catalog on every change, without debouncing.
async function checkHostCatalog(expected) {
  Object.assign(process.env, {
    NO_UI: 'true',
    APPIUM_MCP_EVIDENCE: 'false',
    APPIUM_MCP_OTEL_ENABLED: 'false',
    APPIUM_MCP_ON_CLIENT_DISCONNECT: 'skip',
  });
  const {createAgentServer} = await import('../../packages/appium-mcp/dist/experimental/agent-server.js');
  const server = await createAgentServer();
  const client = new Client({name: 'host-catalog', version: '1'});
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const reads = [];
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    reads.push(client.listTools());
  });
  try {
    await Promise.all([client.connect(ct), server.connect(st)]);
    assert.deepEqual((await client.listTools()).tools, expected.off);
    const modes = ['refs', 'interaction', 'focused', 'off', 'refs', 'off'];
    let bytes = 0;
    for (const mode of modes) {
      server.setMode(mode);
      await client.ping();
      assert.equal(reads.length, 1, 'Expected one refresh for ' + mode);
      const response = await reads.pop();
      assert.deepEqual(response.tools, expected[mode]);
      bytes += Buffer.byteLength(JSON.stringify(response));
    }
    return {instructions: encode(client.getInstructions()).length, changes: modes.length, listBytes: bytes};
  } finally {
    await client.close();
  }
}

if (process.argv[2] === '--focused') {
  const compact = await listTools('.', 'agent-compact');
  const focused = await listTools('.', 'agent-focused');
  const standaloneRefs = await listTools('.', 'agent-refs');
  const names = new Set(focused.map((tool) => tool.name));
  const expected = [
    'agent_actions',
    'agent_scroll',
    'agent_snapshot',
    'alert',
    'app_lifecycle',
    'context',
    'find_element',
    'gesture',
    'get_page_source',
    'mobile_keyboard',
    'perform_actions',
    'screenshot',
    'session_management',
  ].map((name) => 'appium_' + name);
  assert.deepEqual([...names].sort(), expected.sort());
  const off = selectAgentTools(compact, 'off');
  const interaction = selectAgentTools(compact, 'interaction');
  const refs = selectAgentTools(compact, 'refs');
  assert.deepEqual(
    refs,
    focused.filter(({name}) => name.startsWith('appium_agent_')),
  );
  assert.deepEqual(
    standaloneRefs,
    compact.filter((tool) => refs.includes(tool) || tool.name === 'appium_session_management'),
  );
  assert.deepEqual(off, await listTools('.'));
  assert.deepEqual(focused, selectAgentTools(compact, 'focused'));
  assert.deepEqual(interaction.map(({name}) => name).sort(), [
    'appium_agent_actions',
    'appium_agent_scroll',
    'appium_agent_snapshot',
    'appium_alert',
    'appium_mobile_keyboard',
    'appium_screenshot',
  ]);
  console.log(
    JSON.stringify(
      {
        encoding: 'o200k_base',
        compact: catalogMetrics(compact),
        focused: catalogMetrics(focused),
        interaction: catalogMetrics(interaction),
        refs: catalogMetrics(refs),
        standaloneRefs: catalogMetrics(standaloneRefs),
        off: catalogMetrics(off),
        host: await checkHostCatalog({off, refs, interaction, focused}),
        focusedNames: [...names],
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

function apply(observation, previous) {
  if (observation.rows) {
    return observation.rows;
  }
  assert.equal(observation.base, previous.id);
  const rows = previous.controls.map((c) => c.row);
  rows.length = observation.length;
  for (const [index, row] of observation.updates) {
    rows[index] = row;
  }
  return rows;
}

const traceFile = new URL('../mobile-workflows/results/compact/replay.jsonl', import.meta.url);
const traces = (await readFile(traceFile, 'utf8'))
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
const replay = {observations: 0, beforeTokens: 0, afterTokens: 0, replacements: 0};
for (const {observations} of traces) {
  let previous;
  for (const original of observations) {
    const rows = apply(original, previous);
    const controls = rows.map((row) => ({row}));
    const progress = {};
    for (const key of ['completed', 'scrolls']) {
      if (key in original) {
        progress[key] = original[key];
      }
    }
    const text = snapshotResponse(original.snapshot, controls, original.base ? previous : undefined, progress);
    const candidate = JSON.parse(text);
    assert.deepEqual(apply(candidate, previous), rows);
    replay.observations++;
    replay.beforeTokens += encode(JSON.stringify(original)).length;
    replay.afterTokens += encode(text).length;
    if (original.base && candidate.rows) {
      replay.replacements++;
    }
    previous = {id: original.snapshot, controls};
  }
}
console.log(
  JSON.stringify(
    {
      encoding: 'o200k_base',
      standard: await catalog(process.argv[3] ?? '.'),
      before: await catalog(process.argv[2] ?? '.', 'agent-compact'),
      after: await catalog(process.argv[3] ?? '.', 'agent-compact'),
      replay,
    },
    null,
    2,
  ),
);
