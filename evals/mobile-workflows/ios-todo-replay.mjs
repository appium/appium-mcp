// Diagnostic replay of the six observed Focused calls. Never load this into an agent session.
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const [port] = process.argv.slice(2);
if (!/^\d+$/.test(port)) {
  throw new Error('Pass the dedicated local Focused MCP port');
}
const client = new Client({name: 'focused-replay', version: '1'});
await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));

async function call(name, args = {}) {
  const start = performance.now();
  const result = await client.callTool({name, arguments: args});
  const ms = Math.round(performance.now() - start);
  console.log(JSON.stringify({name, ms}));
  if (result.isError || result.content[0]?.type !== 'text') {
    throw new Error(`Unexpected result from ${name}`);
  }
  return result.content[0].text;
}

try {
  let current = JSON.parse(await call('appium_agent_snapshot'));
  for (const label of ['4. Tips', 'Actions', 'Convert to todo', 'Back']) {
    const locate = () => current.rows?.findIndex((row) => row[1]?.endsWith(label)) ?? -1;
    for (let retry = 0; retry < 4 && locate() < 0; retry++) {
      await delay(150);
      current = JSON.parse(await call('appium_agent_snapshot'));
    }
    const ref = locate();
    if (ref < 0) {
      throw new Error(`Missing ${label}`);
    }
    current = JSON.parse(
      await call('appium_agent_actions', {snapshot: current.snapshot, steps: [{ref, action: 'tap'}]}),
    );
  }
  await call('appium_get_page_source');
} finally {
  await client.close();
}
