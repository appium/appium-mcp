import assert from 'node:assert/strict';

import {configureStdioTransportLogging, createAppiumMcpServer} from '../../packages/appium-mcp/dist/core.js';
import {adapterFor} from '../../packages/appium-mcp/dist/drivers/adapter.js';
import AgentRefsPlugin from '../../packages/appium-mcp/dist/experimental/agent-refs.js';
import {attachSession} from '../../packages/appium-mcp/dist/session/attach.js';

configureStdioTransportLogging();
const [sessionId, remoteServerUrl, mode] = process.argv.slice(2);
assert.equal(new URL(remoteServerUrl).hostname, '127.0.0.1');
assert.equal(await attachSession({sessionId, remoteServerUrl}), 'attached');
// Evaluation-only fault injection. Replay one real pre-tap hierarchy in
// memory, then require the server to read twice from the live device.
class DelayedDisplay extends AgentRefsPlugin {
  async observe(core, id, request) {
    const adapter = adapterFor(core.getSessionInfo(sessionId).driver);
    if (request.steps?.[0]?.action === 'tap') {
      this.before = await adapter.getPageSource();
    }
    if (!request.includeText?.changedFrom) {
      return super.observe(core, id, request);
    }
    assert.ok(this.before);
    const read = adapter.getPageSource;
    let samples = 0;
    try {
      adapter.getPageSource = async () => (samples++ === 0 ? this.before : read());
      const result = await super.observe(core, id, request);
      assert.ok(samples >= 3);
      return result;
    } finally {
      adapter.getPageSource = read;
      this.before = undefined;
    }
  }
}

const plugin = mode === '--stale-display' ? new DelayedDisplay() : new AgentRefsPlugin();
const server = await createAppiumMcpServer({plugins: [plugin]});
await server.start({transportType: 'stdio'});
