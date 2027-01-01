import {DOMParser} from '@xmldom/xmldom';
import xpath from 'xpath';
import {z} from 'zod';

import {configureStdioTransportLogging, createAppiumMcpServer} from '../../packages/appium-mcp/dist/core.js';
import {AgentUiPlugin} from '../../packages/appium-mcp/dist/experimental/agent-ui.js';
import {setSession} from '../../packages/appium-mcp/dist/session-store.js';
import {matrixFixture} from './matrix-fixture.mjs';
import {buttonXml} from './screen.mjs';

configureStdioTransportLogging();
let commands = 0;
let clicked = false;
const authoring = process.argv.includes('--authoring');
const submitLabel = authoring && process.argv.includes('--renamed') ? 'Send' : 'Submit';
const resultLabel = authoring && process.argv.includes('--regression') ? 'Rejected' : 'Done';
const batchMode = process.argv.includes('--batch');
let applied = false;
const formMode = process.argv.includes('--form');
let fieldText = 'Draft';
const elementId = '00000000-0000-4000-8000-000000000001';
function source() {
  const items = Array.from(
    {length: 40},
    (_, i) =>
      `<android.widget.TextView class="android.widget.TextView" resource-id="demo:id/label${i}" text="Item ${i}" clickable="false" displayed="true" enabled="true"/>`,
  );
  const button = buttonXml(submitLabel, clicked, resultLabel);
  const apply = batchMode
    ? `<android.widget.Button resource-id="demo:id/apply" text="${applied ? 'Applied' : 'Apply'}" clickable="true" enabled="true"/>`
    : '';
  const field = formMode
    ? `<android.widget.EditText resource-id="demo:id/name" text="${fieldText}" enabled="true"/>`
    : '';
  return `<hierarchy><android.widget.LinearLayout>${items.join('')}${field}${button}${apply}</android.widget.LinearLayout></hierarchy>`;
}
const driver = {
  async getPageSource() {
    commands++;
    return source();
  },
  async getAppiumContext() {
    commands++;
    return 'NATIVE_APP';
  },
  async findElement(strategy, selector) {
    commands++;
    if (strategy !== 'id' || selector !== 'demo:id/submit') {
      throw new Error('Missing control');
    }
    return {ELEMENT: elementId};
  },
  async findElements(strategy, selector) {
    commands++;
    if (authoring && strategy === 'id') {
      return selector === 'demo:id/submit' ? [{ELEMENT: elementId}] : [];
    }
    if (strategy !== 'xpath') {
      throw new Error('Expected XPath');
    }
    const ids = {'demo:id/apply': 'apply-id', 'demo:id/name': 'name-id', 'demo:id/submit': elementId};
    return xpath
      .select(selector, new DOMParser().parseFromString(source(), 'application/xml'))
      .map((node) => ({ELEMENT: ids[node.getAttribute('resource-id')]}));
  },
  async elementClear(id) {
    commands++;
    if (!formMode || id !== 'name-id') {
      throw new Error('Unexpected clear');
    }
    fieldText = '';
  },
  async elementSendKeys(id, text) {
    commands++;
    if (!formMode || id !== 'name-id' || text !== '東京' || fieldText !== '') {
      throw new Error('Unexpected text entry');
    }
    fieldText += text;
  },
  async elementClick(id) {
    commands++;
    if (batchMode && id === 'apply-id' && clicked && !applied) {
      applied = true;
      return;
    }
    if (id !== elementId || clicked || (formMode && fieldText !== '東京')) {
      throw new Error('Unexpected click');
    }
    clicked = true;
  },
};
const metrics = {
  name: 'fixture-metrics',
  version: '1',
  register(registry) {
    registry.addTool({
      name: 'fixture_reset',
      description: 'Read counters and reset fixture',
      parameters: z.object({}),
      execute: async () => {
        const stats = JSON.stringify({commands, clicked, applied});
        commands = 0;
        clicked = false;
        applied = false;
        fieldText = 'Draft';
        return stats;
      },
    });
  },
};
const matrix = process.argv.includes('--matrix');
const fixture = matrix ? matrixFixture() : {driver, metrics};
await setSession(fixture.driver, 'fixture', {
  platformName: 'Android',
  ...(authoring ? {'appium:automationName': 'UiAutomator2'} : {}),
});
const server = await createAppiumMcpServer({
  plugins: [new AgentUiPlugin(), fixture.metrics],
});
await server.start({transportType: 'stdio'});
