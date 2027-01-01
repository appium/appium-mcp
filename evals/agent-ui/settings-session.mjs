import assert from 'node:assert/strict';

import {configureStdioTransportLogging, createAppiumMcpServer} from '../../packages/appium-mcp/dist/core.js';
import AgentRefsPlugin from '../../packages/appium-mcp/dist/experimental/agent-refs.js';
import {attachSession} from '../../packages/appium-mcp/dist/session/attach.js';

configureStdioTransportLogging();
const [sessionId, remoteServerUrl] = process.argv.slice(2);
assert.equal(new URL(remoteServerUrl).hostname, '127.0.0.1');
assert.equal(await attachSession({sessionId, remoteServerUrl}), 'attached');
const server = await createAppiumMcpServer({plugins: [new AgentRefsPlugin()]});
await server.start({transportType: 'stdio'});
