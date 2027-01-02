import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

import {createEmbeddedSession} from '../../packages/appium-mcp/dist/drivers/embedded/create-session.js';
import AgentTracePlugin from '../../packages/appium-mcp/dist/experimental/agent-trace.js';

const serial = process.argv[2];
assert.match(serial ?? '', /^emulator-\d+$/, 'Supply a disposable emulator serial');
const shell = (...args) => execFileSync('adb', ['-s', serial, 'shell', ...args], {encoding: 'utf8'}).trim();
assert.equal(shell('getprop', 'ro.kernel.qemu'), '1');
const settings = 'com.android.settings';
const search = 'com.google.android.settings.intelligence';
const session = await createEmbeddedSession('android', {
  platformName: 'Android',
  'appium:automationName': 'UiAutomator2',
  'appium:udid': serial,
  'appium:appPackage': settings,
  'appium:appActivity': '.Settings',
  'appium:noReset': true,
});
try {
  session.metadata = {platform: 'android', automationName: 'UiAutomator2'};
  const tools = new Map();
  new AgentTracePlugin().register(
    {
      addTool(tool) {
        tools.set(tool.name, tool);
      },
    },
    {getSessionInfo: () => session},
  );
  async function call(name, args = {}) {
    const result = await tools.get('appium_agent_' + name).execute(args);
    assert.ok(!result.isError, result.content[0].text);
    if (name !== 'record') {
      return JSON.parse(result.content[0].text);
    }
  }
  async function perform(step, roleOrLabel, selector, options = {}) {
    let snapshot, ref;
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) {
        await delay(500);
      }
      // The Back control can appear while the search input is still attaching.
      if (
        step.action === 'type' &&
        !/mServedView=.*app:id\/open_search_view_edit_text/.test(shell('dumpsys', 'input_method'))
      ) {
        continue;
      }
      const page = await call('snapshot');
      const refs = page.rows.flatMap(([role, label], index) =>
        role === roleOrLabel || label === roleOrLabel ? [index] : [],
      );
      if (!refs.length) {
        continue;
      }
      assert.equal(refs.length, 1, roleOrLabel);
      snapshot = page.snapshot;
      ref = refs[0];
      break;
    }
    assert.ok(ref !== undefined, roleOrLabel);
    const result = await call('actions', {
      snapshot,
      steps: [{...step, ref}],
      includeLocator: 'identifier',
      ...options,
    });
    const evidence = (result.tapLocators ?? result.editLocators)?.[0];
    assert.equal(evidence?.unique, true);
    assert.equal(evidence.sameElement, true);
    assert.deepEqual(evidence.locator, {strategy: 'id', selector});
    return result;
  }
  shell('am', 'force-stop', search);
  shell('am', 'start', '-S', '-W', '-a', 'android.settings.SETTINGS');
  const bar = settings + ':id/search_action_bar';
  const field = search + ':id/open_search_view_edit_text';
  await call('record', {action: 'author'});
  const result = await perform({action: 'tap'}, bar, bar, {
    watch: {label: 'Back', until: 'appeared', ms: 5000},
    verifyLocator: true,
  });
  assert.equal(result.targetReached, true);
  assert.equal(result.condition.target?.sameElement, true);
  assert.equal(result.condition.target.unique, true);
  await perform({action: 'type', text: 'display'}, 'EditText', field);
  await perform({action: 'clear'}, 'EditText', field);
  await call('record', {action: 'finish'});
  const history = await call('history', {authoring: true});
  assert.deepEqual(history, {
    active: false,
    stopped: 'finished',
    steps: ['tap', 'type', 'clear'].map((action) => ({
      action,
      target: {strategy: 'id', selector: action === 'tap' ? bar : field},
    })),
  });
  console.log('Settings authoring passed');
} finally {
  await session.driver.deleteSession(session.sessionId);
}
