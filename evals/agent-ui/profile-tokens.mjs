import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {encode} from 'gpt-tokenizer/encoding/o200k_base';

import {snapshotResponse} from '../../dist/experimental/observation.js';

async function catalog(root, plugin) {
  const client = new Client({name: 'catalog-size', version: '1'});
  const transport = new StdioClientTransport({
    command: process.execPath,
    cwd: resolve(root),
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
    const agentTools = tools.filter((t) => t.name.startsWith('appium_agent_'));
    assert.equal(agentTools.length > 0, Boolean(plugin));
    return {
      tools: tools.length,
      agentTools: agentTools.length,
      tokens: encode(JSON.stringify(tools)).length,
      agentTokens: agentTools.length ? encode(JSON.stringify(agentTools)).length : 0,
    };
  } finally {
    await client.close();
  }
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
    const text = snapshotResponse(original.snapshot, controls, original.base ? previous : undefined, true, progress);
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
      before: await catalog(process.argv[2], 'agent-actions'),
      after: await catalog(process.argv[3] ?? '.', 'agent-compact'),
      replay,
    },
    null,
    2,
  ),
);
