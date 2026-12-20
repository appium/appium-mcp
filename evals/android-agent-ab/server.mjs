import {createAppiumMcpServer} from '../../packages/appium-mcp/dist/core.js';
import AgentActionsPlugin from '../../packages/appium-mcp/dist/experimental/agent-actions.js';
import {safeDeleteAllSessions} from '../../packages/appium-mcp/dist/session-store.js';
import {createSessionAction} from '../../packages/appium-mcp/dist/tools/session/create-session.js';

const [arm, serial, port, platform = 'android', wdaPort, suite = 'settings'] = process.argv.slice(2);
const ios = platform === 'ios';
const validDevice = ios
  ? /^[0-9a-f-]{36}$/i.test(serial) && /^\d+$/.test(wdaPort)
  : platform === 'android' && /^emulator-\d+$/.test(serial);
const hosted = ['off', 'refs', 'auto'].includes(arm);
if ((!hosted && !['existing', 'experimental', 'compact', 'focused'].includes(arm)) || !validDevice) {
  throw new Error('Expected arm and emulator serial');
}
const startup = process.env.EVAL_IOS_STARTUP;
const measureStartup = ios && suite === 'workflows';
const mark = (phase) => {
  if (measureStartup) {
    console.log('EVAL_STARTUP', phase, Date.now());
  }
};
mark('imports');
const cold = suite === 'cold-workflow';
const parallelWda = measureStartup && process.env.EVAL_PARALLEL_WDA === '1';
if (parallelWda) {
  // Load only the selected driver while the simulator starts the runner.
  await import('appium-xcuitest-driver');
  mark('driverReady');
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      const response = await fetch(`http://127.0.0.1:${wdaPort}/status`, {signal: AbortSignal.timeout(1000)});
      const {value} = await response.json();
      if (response.ok && value?.build?.productBundleIdentifier?.startsWith('com.facebook.WebDriverAgentRunner')) {
        break;
      }
    } catch {
      // The simulator may still be launching the installed runner.
    }
    if (Date.now() > deadline) {
      throw new Error('Dedicated simulator WDA did not become ready');
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  mark('wdaReady');
}
if (!cold) {
  const session = await createSessionAction({
    platform,
    capabilities: {
      'appium:udid': serial,
      'appium:noReset': true,
      ...(ios && {
        ...(process.env.EVAL_IOS_TYPING && {'appium:maxTypingFrequency': Number(process.env.EVAL_IOS_TYPING)}),
        'appium:bundleId':
          suite === 'workflows' ? process.env.EVAL_BUNDLE || 'io.appium.mcp.workflow' : 'io.appium.mcp.AgentABFixture',
        ...(!parallelWda && process.env.EVAL_PREINSTALLED_WDA === '1'
          ? {
              'appium:usePreinstalledWDA': true,
              'appium:wdaLocalPort': Number(wdaPort),
              'appium:wdaRemotePort': Number(wdaPort),
              'appium:mjpegServerPort': Number(process.env.MJPEG_SERVER_PORT || 9100),
            }
          : {'appium:webDriverAgentUrl': `http://127.0.0.1:${wdaPort}`}),
        ...(['idle', 'short'].includes(process.env.EVAL_IOS_TIMING) && {
          'appium:waitForIdleTimeout': 1,
        }),
        ...(['cool', 'short'].includes(process.env.EVAL_IOS_TIMING) && {
          'appium:settings[animationCoolOffTimeout]': 0,
        }),
        ...(measureStartup && ['no-logs', 'lean'].includes(startup) && {'appium:skipLogCapture': true}),
        // The real-app runner launches the AUT itself after discovery on every arm.
        ...(measureStartup && ['host-launch', 'lean'].includes(startup)
          ? {'appium:autoLaunch': false}
          : {'appium:forceAppLaunch': true}),
        'appium:shouldTerminateApp': true,
      }),
      'appium:newCommandTimeout': 300,
    },
  });
  if (session.isError) {
    throw new Error(session.content[0].text);
  }
}
mark('session');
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
  const {default: AgentFocusedPlugin} = await import('../../packages/appium-mcp/dist/experimental/agent-focused.js');
  plugins.push(
    new AgentFocusedPlugin({
      observeGestures: ios && process.env.EVAL_OBSERVE_GESTURES === '1',
      iosTextInput: ios && process.env.EVAL_IOS_TEXT === '1',
      iosInputRefs: ios && process.env.EVAL_IOS_INPUT_REFS === '1',
    }),
  );
}
if (arm === 'compact') {
  const {default: AgentCompactPlugin} = await import('../../packages/appium-mcp/dist/experimental/agent-compact.js');
  plugins.push(new AgentCompactPlugin());
}
async function createServer() {
  if (hosted) {
    const {createAgentServer} = await import('../../packages/appium-mcp/dist/experimental/agent-server.js');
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
mark('listening');
console.log('AGENT_AB_READY');
