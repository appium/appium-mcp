import {DOMParser} from '@xmldom/xmldom';
import xpath from 'xpath';
import {z} from 'zod';

import {configureStdioTransportLogging, createAppiumMcpServer} from '../../dist/core.js';
import AgentUiPlugin from '../../dist/experimental/agent-ui.js';
import {setSession} from '../../dist/session-store.js';

configureStdioTransportLogging();
let commands = 0;
let clicked = false;
const elementId = '00000000-0000-4000-8000-000000000001';
function source() {
  const items = Array.from(
    {length: 40},
    (_, i) =>
      `<android.widget.TextView class="android.widget.TextView" resource-id="demo:id/label${i}" text="Item ${i}" clickable="false" displayed="true" enabled="true"/>`,
  );
  const button = `<android.widget.Button class="android.widget.Button" resource-id="demo:id/submit" text="${clicked ? 'Done' : 'Submit'}" clickable="true" enabled="true" displayed="true"/>`;
  return `<hierarchy><android.widget.LinearLayout>${items.join('')}${button}</android.widget.LinearLayout></hierarchy>`;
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
    if (strategy !== 'xpath') {
      throw new Error('Expected XPath');
    }
    return xpath
      .select(selector, new DOMParser().parseFromString(source(), 'application/xml'))
      .map(() => ({ELEMENT: elementId}));
  },
  async elementClick(id) {
    commands++;
    if (id !== elementId || clicked) {
      throw new Error('Unexpected click');
    }
    clicked = true;
  },
};
await setSession(driver, 'fixture', {platformName: 'Android'});
const metrics = {
  name: 'fixture-metrics',
  version: '1',
  register(registry) {
    registry.addTool({
      name: 'fixture_reset',
      description: 'Read counters and reset fixture',
      parameters: z.object({}),
      execute: async () => {
        const stats = JSON.stringify({commands, clicked});
        commands = 0;
        clicked = false;
        return stats;
      },
    });
  },
};
const server = await createAppiumMcpServer({plugins: [new AgentUiPlugin(), metrics]});
await server.start({transportType: 'stdio'});
