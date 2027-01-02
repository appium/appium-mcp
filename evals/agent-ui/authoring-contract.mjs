import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const dist = new URL('../../packages/appium-mcp/dist/', import.meta.url);
async function discover(mode) {
  const args = [fileURLToPath(new URL('index.js', dist))];
  if (mode) {
    args.push('--plugin', fileURLToPath(new URL('experimental/agent-' + mode + '.js', dist)));
  }
  const client = new Client({name: 'authoring-contract', version: '1'});
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args,
        env: {NO_UI: 'true', APPIUM_MCP_ON_CLIENT_DISCONNECT: 'skip'},
      }),
    );
    const {tools} = await client.listTools();
    return new Map(tools.map(({name, inputSchema}) => [name, inputSchema]));
  } finally {
    await client.close();
  }
}
const shared = {
  snapshot: ['locatorFor', 'verifyLocator', 'compareLocator'],
  actions: ['includeLocator', 'includeGesture', 'watch', 'verifyLocator'],
  scroll: ['includeLocator'],
};
const standard = await discover();
assert.ok(!standard.has('appium_agent_snapshot'));
assert.ok(!standard.has('appium_agent_recording'));
let baseline;
for (const mode of ['refs', 'focused', 'trace', 'recording']) {
  const tools = await discover(mode);
  assert.equal(tools.has('appium_agent_recording'), mode === 'recording');
  const schemas = {};
  for (const [name, fields] of Object.entries(shared)) {
    const schema = tools.get('appium_agent_' + name);
    assert.equal(schema.additionalProperties, false, mode + ' ' + name);
    for (const field of fields) {
      assert.ok(schema?.properties[field], mode + ' ' + name + '.' + field);
      assert.ok(!schema.required?.includes(field));
      schemas[name + '.' + field] = schema.properties[field];
    }
  }
  const forms = schemas['snapshot.locatorFor'].anyOf;
  assert.deepEqual(forms.map(({type}) => type).sort(), ['array', 'object', 'string']);
  const scoped = forms.find((option) => option.type === 'object');
  assert.deepEqual(scoped.required, ['label', 'role']);
  assert.equal(scoped.properties.title.type, 'string');
  assert.equal(scoped.additionalProperties, false);
  baseline ??= schemas;
  assert.deepEqual(schemas, baseline);
  assert.equal(tools.has('appium_agent_record'), mode === 'trace');
  assert.equal(tools.has('appium_agent_history'), mode === 'trace');
  if (mode === 'trace') {
    assert.ok(tools.get('appium_agent_history').properties.authoring);
    const actions = tools.get('appium_agent_record').properties.action.enum;
    assert.ok(actions.includes('author') && actions.includes('finish'));
  }
}
console.log('Authoring contract passed across default, Refs, Focused, Trace and Recording');
