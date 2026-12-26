import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {DOMParser} from '@xmldom/xmldom';
import {encode} from 'gpt-tokenizer/encoding/o200k_base';

const batchMode = process.argv.includes('--batch');
const formMode = process.argv.includes('--form');
const client = new Client({name: 'agent-ui-benchmark', version: '1'});
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [
    fileURLToPath(new URL('./fixture.mjs', import.meta.url)),
    ...(formMode ? ['--form'] : batchMode ? ['--batch'] : []),
  ],
  env: {
    NO_UI: 'true',
    APPIUM_MCP_EVIDENCE: 'false',
    APPIUM_MCP_OTEL_ENABLED: 'false',
    APPIUM_MCP_ON_CLIENT_DISCONNECT: 'skip',
  },
  stderr: 'ignore',
});
const reset = async () => JSON.parse((await client.callTool({name: 'fixture_reset', arguments: {}})).content[0].text);

async function trial(candidate) {
  const responses = [];
  let calls = 0;
  async function call(name, args = {}) {
    calls++;
    const result = await client.callTool({name, arguments: args});
    responses.push(result);
    assert.ok(!result.isError, result.content[0]?.text);
    return result.content[0].text;
  }
  let snapMs;
  let actionMs;
  let success = false;
  const start = performance.now();
  try {
    const compact = formMode || batchMode || candidate;
    const first = await call(compact ? 'appium_agent_snapshot' : 'appium_get_page_source');
    snapMs = performance.now() - start;
    if (compact) {
      const {snapshot, rows} = JSON.parse(first);
      const refFor = (label) => {
        const ref = rows.findIndex((row) => row[1] === label);
        assert.ok(ref >= 0);
        return ref;
      };
      let generation = snapshot;
      const applyDiff = (text) => {
        const diff = JSON.parse(text);
        if (diff.rows) {
          rows.splice(0, rows.length, ...diff.rows);
          generation = diff.snapshot;
          return diff;
        }
        assert.equal(diff.base, generation);
        generation = diff.snapshot;
        rows.length = diff.length;
        for (const [i, row] of diff.updates) {
          rows[i] = row;
        }
        return diff;
      };
      if (formMode) {
        const groups = candidate ? [['clear', 'type', 'tap']] : [['clear'], ['type'], ['tap']];
        for (const group of groups) {
          const steps = group.map((action) => {
            if (action === 'tap') {
              return {action, ref: refFor('Submit')};
            }
            const ref = rows.findIndex(([role]) => role === 'EditText');
            assert.ok(ref >= 0);
            return action === 'clear' ? {action, ref} : {action, ref, text: '東京'};
          });
          const diff = applyDiff(await call('appium_agent_actions', {snapshot: generation, steps}));
          assert.equal(diff.completed, steps.length);
        }
        assert.deepEqual(rows[refFor('東京')], ['EditText', '東京']);
      } else if (batchMode && candidate) {
        const refs = ['Submit', 'Apply'].map(refFor);
        const diff = applyDiff(
          await call('appium_agent_actions', {snapshot, steps: refs.map((ref) => ({action: 'tap', ref}))}),
        );
        assert.equal(diff.completed, 2);
      } else {
        for (const label of batchMode ? ['Submit', 'Apply'] : ['Submit']) {
          applyDiff(
            await call('appium_agent_actions', {
              snapshot: generation,
              steps: [{action: 'tap', ref: refFor(label)}],
            }),
          );
        }
      }
      assert.deepEqual(rows[refFor('Done')], ['Button', 'Done']);
      if (batchMode) {
        assert.deepEqual(rows[refFor('Applied')], ['Button', 'Applied']);
      }
    } else {
      const xml = first.match(/```xml ([\s\S]+)```/)[1];
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const button = Array.from(doc.getElementsByTagName('android.widget.Button')).find(
        (node) => node.getAttribute('text') === 'Submit',
      );
      const found = await call('appium_find_element', {strategy: 'id', selector: button.getAttribute('resource-id')});
      const id = found.match(/^elementId '([^']+)'/)[1];
      await call('appium_gesture', {action: 'tap', elementUUID: id});
      assert.match(await call('appium_get_page_source'), /text="Done"/);
    }
    actionMs = performance.now() - start - snapMs;
    success = true;
  } catch (error) {
    console.error(error.message);
  }
  const {clicked, applied, commands} = await reset();
  const payloads = responses.map((result) => JSON.stringify(result));
  return {
    success: success && clicked && (!batchMode || applied),
    calls,
    commands,
    bytes: payloads.reduce((sum, s) => sum + Buffer.byteLength(s), 0),
    tokens: payloads.reduce((sum, s) => sum + encode(s).length, 0),
    snapMs,
    actionMs,
    totalMs: snapMs + actionMs,
  };
}

try {
  await client.connect(transport);
  const samples = [[], []];
  for (let i = 0; i < 35; i++) {
    for (const mode of [i % 2, 1 - (i % 2)]) {
      const sample = await trial(mode === 1);
      if (i >= 5) {
        samples[mode].push(sample);
      }
    }
  }
  for (const [i, runs] of samples.entries()) {
    const successful = runs.filter((run) => run.success);
    const report = {
      mode: (formMode
        ? ['single form actions', 'mixed form actions']
        : batchMode
          ? ['single taps', 'batch taps']
          : ['existing', 'compact']
      )[i],
      success: successful.length,
      trials: runs.length,
    };
    for (const key of ['calls', 'commands', 'bytes', 'tokens', 'snapMs', 'actionMs', 'totalMs']) {
      const values = successful.map((run) => run[key]).sort((a, b) => a - b);
      report[key] = [0.5, 0.95].map((q) => values[Math.ceil(q * values.length) - 1]);
    }
    console.log(JSON.stringify(report));
    if (successful.length !== runs.length) {
      process.exitCode = 1;
    }
  }
} finally {
  await client.close();
}
