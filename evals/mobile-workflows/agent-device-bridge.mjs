import http from 'node:http';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';

const [command, serial, port, platform] = process.argv.slice(2);
const session = process.env.AGENT_DEVICE_SESSION;
const client = new Client({name: 'mobile-workflow-eval', version: '1'});
await client.connect(
  new StdioClientTransport({
    command,
    args: ['mcp'],
    env: {
      PATH: process.env.PATH,
      ...(process.env.ANDROID_HOME && {ANDROID_HOME: process.env.ANDROID_HOME}),
      AGENT_DEVICE_SESSION: session,
      AGENT_DEVICE_STATE_DIR: process.env.AGENT_DEVICE_STATE_DIR,
    },
  }),
);

const allowed = new Set(
  'alert back click fill find focus gesture get is keyboard longpress press screenshot scroll snapshot swipe type wait'.split(
    ' ',
  ),
);
function inScope(name, args) {
  if (['path', 'out', 'recordAs', 'device', 'deviceTarget'].some((key) => key in args)) {
    return false;
  }
  if (
    (args.session && args.session !== session) ||
    (args.serial && args.serial !== serial) ||
    (args.udid && args.udid !== serial) ||
    (args.platform && args.platform !== platform)
  ) {
    return false;
  }
  if (name === 'batch') {
    return (
      Array.isArray(args.steps) && args.steps.every((s) => s.command !== 'batch' && inScope(s.command, s.input ?? {}))
    );
  }
  return allowed.has(name) || (name === 'diff' && args.kind === 'snapshot');
}

const httpServer = http.createServer(async (req, res) => {
  if (req.url !== '/mcp' || req.method !== 'POST') {
    res.writeHead(405).end();
    return;
  }
  try {
    const server = new Server({name: 'agent-device', version: '0.22.2'}, {capabilities: {tools: {}}});
    server.setRequestHandler(ListToolsRequestSchema, (r) => client.listTools(r.params));
    server.setRequestHandler(CallToolRequestSchema, (r) => {
      const {name, arguments: args = {}} = r.params;
      if (!inScope(name, args)) {
        return {isError: true, content: [{type: 'text', text: 'Use UI tools on the active device session.'}]};
      }
      return client.callTool({name, arguments: {...args, session}});
    });
    const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
    await server.connect(transport);
    res.on('close', () => transport.close());
    await transport.handleRequest(req, res);
  } catch (error) {
    console.error(error.message);
    if (!res.headersSent) {
      res.writeHead(500);
    }
    res.end();
  }
});
httpServer.listen(Number(port), '127.0.0.1', () => console.log('AGENT_AB_READY'));
process.on('SIGTERM', async () => {
  httpServer.close();
  await client.close();
  process.exit(0);
});
