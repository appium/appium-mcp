import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

// Exercise the same MCP contract a coding agent sees on two app revisions.
async function observe(renamed, previous) {
  const client = new Client({name: 'native-authoring', version: '1'});
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./fixture.mjs', import.meta.url)), '--authoring', ...(renamed ? ['--renamed'] : [])],
    env: {NO_UI: 'true', APPIUM_MCP_ON_CLIENT_DISCONNECT: 'skip'},
  });
  async function call(name, args = {}) {
    const result = await client.callTool({name, arguments: args});
    assert.ok(!result.isError, result.content[0]?.text);
    return JSON.parse(result.content[0].text);
  }
  const check = (locatorFor) => call('appium_agent_snapshot', {locatorFor, verifyLocator: true});
  try {
    await client.connect(transport);
    if (process.argv.includes('--cost') && renamed) {
      const {encode} = await import('gpt-tokenizer/encoding/o200k_base');
      const {tools} = await client.listTools();
      const tokens = encode(
        JSON.stringify(tools.filter(({name}) => ['appium_agent_snapshot', 'appium_agent_actions'].includes(name))),
      ).length;
      await call('fixture_reset');
      const missing = await check('Submit');
      assert.equal(missing.target, null);
      const miss = await call('fixture_reset');
      assert.equal((await check('Send')).target.sameElement, true);
      const hit = await call('fixture_reset');
      console.log(JSON.stringify({tokens, miss: miss.commands, hit: hit.commands}));
    }
    if (renamed) {
      assert.equal((await check('Submit')).target, null);
    }
    const label = renamed ? 'Send' : 'Submit';
    const {target} = await call('appium_agent_snapshot', {
      locatorFor: label,
      verifyLocator: true,
      compareLocator: previous,
    });
    if (previous) {
      assert.equal(target.previousMatch, 'missing');
    }
    const {snapshot, target: stable} = await call('appium_agent_snapshot', {
      locatorFor: label,
      verifyLocator: 'identifier',
    });
    assert.deepEqual(stable.locator, {strategy: 'id', selector: 'demo:id/submit'});
    assert.equal(stable.unique && stable.sameElement, true);
    assert.equal(target.unique, true);
    assert.equal(target.sameElement, true);
    assert.equal((await call('fixture_reset')).clicked, false);
    assert.ok(target.locator.selector.includes(label));
    const steps = [{action: 'tap', ref: stable.ref}];
    const typo = await client.callTool({
      name: 'appium_agent_actions',
      arguments: {snapshot, steps, includeLocators: 'verified'},
    });
    assert.equal(typo.isError, true);
    assert.equal((await call('fixture_reset')).clicked, false);
    const result = await call('appium_agent_actions', {
      snapshot,
      steps,
      includeLocator: true,
    });
    assert.deepEqual(result.tapLocators, [{step: 0, locator: target.locator, unique: true, sameElement: true}]);
    const {rows} = await call('appium_agent_snapshot');
    assert.ok(rows.some(([role, text]) => role === 'Button' && text === 'Done'));
    return target.locator;
  } finally {
    await client.close();
  }
}

const original = await observe(false);
const replacement = await observe(true, original);
assert.notDeepEqual(original, replacement);
console.log(JSON.stringify({original, replacement}));

if (process.argv.includes('--clients')) {
  const {runClients} = await import('./clients/run.mjs');
  await runClients(original, replacement);
}
