import {createAppiumMcpServer} from '../../dist/core.js';
import AgentActionsPlugin from '../../dist/experimental/agent-actions.js';
import {safeDeleteAllSessions} from '../../dist/session-store.js';
import {createSessionAction} from '../../dist/tools/session/create-session.js';

const [arm, serial, port] = process.argv.slice(2);
if (!['existing', 'experimental'].includes(arm) || !/^emulator-\d+$/.test(serial)) {
  throw new Error('Expected arm and emulator serial');
}
const session = await createSessionAction({
  platform: 'android',
  capabilities: {
    'appium:udid': serial,
    'appium:noReset': true,
    'appium:newCommandTimeout': 300,
  },
});
if (session.isError) {
  throw new Error(session.content[0].text);
}
// Preserve discovery of the normal catalog. Only UI interaction is in scope.
const uiTools =
  /^(generate_locators|appium_(drag_and_drop|perform_actions|get_page_source|find_elements?|gesture|set_value|screenshot|get_element_attribute|get_text|get_window_size|get_active_element|mobile_keyboard|mobile_press_key|alert|agent_.*))$/;
const guard = {
  name: 'android-eval-scope',
  version: '1',
  async beforeCall({toolName, args}) {
    if (!uiTools.test(toolName) || args.saveToFile || args.sessionId) {
      return {isError: true, content: [{type: 'text', text: 'Use UI tools on the active emulator session.'}]};
    }
  },
};
const server = await createAppiumMcpServer({
  plugins: arm === 'experimental' ? [guard, new AgentActionsPlugin()] : [guard],
});
process.on('SIGTERM', async () => {
  await safeDeleteAllSessions();
  process.exit(0);
});
await server.start({
  transportType: 'httpStream',
  httpStream: {host: '127.0.0.1', port: Number(port), endpoint: '/mcp'},
});
console.log('ANDROID_AB_READY');
