import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const client = new Client({name: 'workflow-discovery', version: '1'});
await client.connect(new StreamableHTTPClientTransport(new URL(process.argv[2])));
try {
  const tools = [];
  let cursor;
  do {
    const page = await client.listTools({cursor});
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  console.log(JSON.stringify({server: client.getServerVersion(), tools}));
} finally {
  await client.close();
}
