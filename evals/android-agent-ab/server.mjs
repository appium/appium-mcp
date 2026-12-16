import {createAppiumMcpServer} from '../../dist/core.js';
import AgentActionsPlugin from '../../dist/experimental/agent-actions.js';
import {safeDeleteAllSessions} from '../../dist/session-store.js';
import {createSessionAction} from '../../dist/tools/session/create-session.js';

const [arm, serial, port, platform = 'android', wdaPort, suite = 'settings'] = process.argv.slice(2);
const ios = platform === 'ios';
const validDevice = ios
  ? /^[0-9a-f-]{36}$/i.test(serial) && /^\d+$/.test(wdaPort)
  : platform === 'android' && /^emulator-\d+$/.test(serial);
const hosted = ['off', 'refs', 'auto'].includes(arm);
if ((!hosted && !['existing', 'experimental', 'compact', 'focused'].includes(arm)) || !validDevice) {
  throw new Error('Expected arm and emulator serial');
}
const cold = suite === 'cold-workflow';
if (!cold) {
  const session = await createSessionAction({
    platform,
    capabilities: {
      'appium:udid': serial,
      'appium:noReset': true,
      ...(ios && {
        'appium:bundleId': suite === 'workflows' ? 'io.appium.mcp.workflow' : 'io.appium.mcp.AgentABFixture',
        'appium:webDriverAgentUrl': `http://127.0.0.1:${wdaPort}`,
        'appium:forceAppLaunch': true,
        'appium:shouldTerminateApp': true,
      }),
      'appium:newCommandTimeout': 300,
    },
  });
  if (session.isError) {
    throw new Error(session.content[0].text);
  }
}
// Preserve discovery of the normal catalog. Only UI interaction is in scope.
const uiTools =
  /^(generate_locators|appium_(drag_and_drop|perform_actions|get_page_source|find_elements?|gesture|set_value|screenshot|get_element_attribute|get_text|get_window_size|get_active_element|mobile_keyboard|mobile_press_key|alert|agent_.*))$/;
const guard = {
  name: 'android-eval-scope',
  version: '1',
  async beforeCall({toolName, args, session}) {
    if (cold) {
      if (toolName === 'appium_session_management' && args.action === 'list') {
        return;
      }
      if (toolName === 'appium_session_management' && args.action === 'create' && !session.getSessionId()) {
        const caps = JSON.parse(args.capabilities || '{}');
        // The real session tool receives the model's supplied capabilities. Limit it to the disposable device.
        const allowed = {
          'appium:udid': serial,
          'appium:noReset': true,
          ...(ios && {'appium:webDriverAgentUrl': `http://127.0.0.1:${wdaPort}`}),
        };
        if (
          args.platform === platform &&
          !args.remoteServerUrl &&
          caps['appium:udid'] === serial &&
          (!ios || caps['appium:webDriverAgentUrl'] === allowed['appium:webDriverAgentUrl']) &&
          Object.entries(caps).every(([key, value]) => Object.hasOwn(allowed, key) && value === allowed[key])
        ) {
          return;
        }
      }
      if (
        toolName === 'appium_app_lifecycle' &&
        ['activate', 'query_state'].includes(args.action) &&
        args.id === 'io.appium.mcp.workflow' &&
        (!args.sessionId || args.sessionId === session.getSessionId())
      ) {
        return;
      }
    }
    if (
      !uiTools.test(toolName) ||
      args.saveToFile ||
      (args.sessionId && (!cold || args.sessionId !== session.getSessionId()))
    ) {
      return {isError: true, content: [{type: 'text', text: 'Use UI tools on the active emulator session.'}]};
    }
  },
};
const plugins = [guard];
if (arm === 'experimental') {
  plugins.push(new AgentActionsPlugin());
}
if (arm === 'focused') {
  const {default: AgentFocusedPlugin} = await import('../../dist/experimental/agent-focused.js');
  plugins.push(new AgentFocusedPlugin());
}
if (arm === 'compact') {
  const {default: AgentCompactPlugin} = await import('../../dist/experimental/agent-compact.js');
  plugins.push(new AgentCompactPlugin());
}
async function createServer() {
  if (hosted) {
    const {createAgentServer} = await import('../../dist/experimental/agent-server.js');
    return createAgentServer({mode: arm, plugins});
  }
  return createAppiumMcpServer({plugins});
}
const server = await createServer();
process.on('SIGTERM', async () => {
  await safeDeleteAllSessions();
  process.exit(0);
});
await server.start({
  transportType: 'httpStream',
  httpStream: {host: '127.0.0.1', port: Number(port), endpoint: '/mcp'},
});
console.log('AGENT_AB_READY');
