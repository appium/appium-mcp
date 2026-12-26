import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {encode} from 'gpt-tokenizer/encoding/o200k_base';

const client = new Client({name: 'batch-matrix', version: '1'});
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('./fixture.mjs', import.meta.url)), '--matrix'],
  env: {
    NO_UI: 'true',
    APPIUM_MCP_EVIDENCE: 'false',
    APPIUM_MCP_OTEL_ENABLED: 'false',
    APPIUM_MCP_ON_CLIENT_DISCONNECT: 'skip',
  },
});
const call = (name, args = {}) => client.callTool({name, arguments: args});
function read(result) {
  assert.ok(!result.isError, result.content[0].text);
  return JSON.parse(result.content[0].text);
}

async function trial({count, churn, delayMs}, batch) {
  const configured = await call('fixture_configure', {churn, delayMs});
  assert.ok(!configured.isError);
  const results = [];
  async function measured(name, args) {
    const result = await call(name, args);
    results.push(result);
    return result;
  }
  const start = performance.now();
  const {rows, snapshot} = read(await measured('appium_agent_snapshot'));
  const observed = performance.now();
  let generation = snapshot;
  function ref(key) {
    const index = rows.findIndex(([, label]) => label === 'Tap ' + key);
    assert.notEqual(index, -1);
    return index;
  }
  function apply(diff) {
    if (diff.rows) {
      rows.splice(0, rows.length, ...diff.rows);
      generation = diff.snapshot;
      return diff;
    }
    assert.equal(diff.base, generation);
    rows.length = diff.length;
    for (const [i, row] of diff.updates) {
      rows[i] = row;
    }
    generation = diff.snapshot;
  }
  const keys = Array.from({length: count}, (_, i) => i);
  const expectStop = batch && churn === 'replace' && count > 1;
  if (batch) {
    const result = await measured('appium_agent_actions', {
      snapshot,
      steps: keys.map((key) => ({action: 'tap', ref: ref(key)})),
    });
    if (expectStop) {
      assert.equal(result.isError, true);
      assert.ok(result.content[0].text.includes(`Confirmed 1/${count} actions.`));
      assert.match(result.content[0].text, /Target was replaced/);
    } else {
      const diff = read(result);
      assert.equal(diff.completed, count);
      apply(diff);
    }
  } else {
    for (const key of keys) {
      apply(
        read(await measured('appium_agent_actions', {snapshot: generation, steps: [{action: 'tap', ref: ref(key)}]})),
      );
    }
  }
  const end = performance.now();
  const {commands, clicks} = read(await call('fixture_stats'));
  const expectedKeys = expectStop ? [0] : keys;
  assert.deepEqual(
    clicks,
    expectedKeys.map((key) => (churn === 'replace' && key === 1 ? 'replacement-1' : 'original-' + key)),
  );
  if (!expectStop) {
    const order = Array.from({length: 8}, (_, i) => i);
    if (churn === 'reorder' && count % 2 === 1) {
      order.reverse();
    }
    assert.deepEqual(
      rows,
      order.map((i) => ['Button', (i < count ? 'Done ' : 'Tap ') + i]),
    );
  }
  const payloads = results.map((result) => JSON.stringify(result));
  return {
    stopped: expectStop,
    calls: results.length,
    commands,
    bytes: payloads.reduce((n, s) => n + Buffer.byteLength(s), 0),
    tokens: payloads.reduce((n, s) => n + encode(s).length, 0),
    snapshotMs: observed - start,
    interactionMs: end - observed,
    totalMs: end - start,
  };
}

try {
  await client.connect(transport);
  for (const churn of ['stable', 'reorder', 'replace']) {
    for (const delayMs of [0, 2]) {
      for (const count of [1, 2, 4, 8]) {
        const scenario = {count, churn, delayMs};
        const samples = [[], []];
        for (let round = -2; round < 20; round++) {
          for (const mode of Math.abs(round) % 2 ? [1, 0] : [0, 1]) {
            try {
              const sample = await trial(scenario, mode === 1);
              if (round >= 0) {
                samples[mode].push(sample);
              }
            } catch (cause) {
              throw new Error(JSON.stringify({...scenario, round, mode}), {cause});
            }
          }
        }
        for (const [mode, runs] of samples.entries()) {
          const stopped = runs.filter((run) => run.stopped).length;
          const report = {
            ...scenario,
            mode: mode ? 'batch' : 'single',
            completed: runs.length - stopped,
            stopped,
            trials: runs.length,
          };
          for (const key of ['calls', 'commands', 'bytes', 'tokens', 'snapshotMs', 'interactionMs', 'totalMs']) {
            const sorted = runs.map((run) => run[key]).sort((a, b) => a - b);
            report[key] = [0.5, 0.95].map((q) => Number(sorted[Math.ceil(q * sorted.length) - 1].toFixed(3)));
          }
          console.log(JSON.stringify(report));
        }
      }
    }
  }
} finally {
  await client.close();
}
