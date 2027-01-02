import assert from 'node:assert/strict';

import {configureStdioTransportLogging, createAppiumMcpServer} from '../../packages/appium-mcp/dist/core.js';
import {adapterFor} from '../../packages/appium-mcp/dist/drivers/adapter.js';
import AgentRefsPlugin from '../../packages/appium-mcp/dist/experimental/agent-refs.js';
import {attachSession} from '../../packages/appium-mcp/dist/session/attach.js';
import {recoveryErrors} from './recovery.mjs';

configureStdioTransportLogging();
const [sessionId, remoteServerUrl, mode] = process.argv.slice(2);
assert.equal(new URL(remoteServerUrl).hostname, '127.0.0.1');
assert.equal(await attachSession({sessionId, remoteServerUrl}), 'attached');
// Evaluation-only fault injection. Always require two final live reads.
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
      const plateau = mode === '--plateau';
      const count = plateau ? 2 : 1;
      const sample = plateau
        ? this.before.replace(
            'text="100" resource-id="org.fossify.math:id/result"',
            'text="10" resource-id="org.fossify.math:id/result"',
          )
        : this.before;
      if (plateau) {
        assert.ok(sample !== this.before);
      }
      adapter.getPageSource = async () => (samples++ < count ? sample : read());
      const result = await super.observe(core, id, request);
      assert.ok(samples >= count + 2);
      return result;
    } finally {
      adapter.getPageSource = read;
      this.before = undefined;
    }
  }
}

class InjectOnce extends AgentRefsPlugin {
  pending = true;
  async observe(core, id, request) {
    if ((mode === 'lost' || mode === 'dropped') && (request.steps?.length || request.scroll || request.labels)) {
      if (!this.pending || request.steps?.length !== 1 || request.steps[0].action !== 'tap') {
        return {isError: true, content: [{type: 'text', text: 'Action refused'}]};
      }
      this.pending = false;
      const adapter = adapterFor(core.getSessionInfo(sessionId).driver);
      const click = adapter.elementClick;
      try {
        adapter.elementClick = async (target) => {
          if (mode === 'lost') {
            await click.call(adapter, target);
          }
          throw new Error('Transport interrupted');
        };
        return await super.observe(core, id, request);
      } finally {
        adapter.elementClick = click;
      }
    }
    const matches = mode === 'read' ? !request.steps : request.steps?.[0]?.action === 'tap';
    if (this.pending && matches) {
      this.pending = false;
      return {isError: true, content: [{type: 'text', text: recoveryErrors[mode]}]};
    }
    return super.observe(core, id, request);
  }
}

function createPlugin() {
  if (Object.hasOwn(recoveryErrors, mode)) {
    return new InjectOnce();
  }
  return mode ? new DelayedDisplay() : new AgentRefsPlugin();
}

const plugin = createPlugin();
const server = await createAppiumMcpServer({plugins: [plugin]});
await server.start({transportType: 'stdio'});
