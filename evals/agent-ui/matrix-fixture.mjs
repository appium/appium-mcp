import {setTimeout as delay} from 'node:timers/promises';

import {DOMParser} from '@xmldom/xmldom';
import xpath from 'xpath';
import {z} from 'zod';

// The eight logical controls stay constant as the action count varies.
export function matrixFixture() {
  let controls = [];
  let clicks = [];
  let commands = 0;
  let scenario;

  function source() {
    return (
      '<hierarchy>' +
      controls
        .map(
          ({key, done}) =>
            `<android.widget.Button resource-id="id/${key}" text="${done ? 'Done' : 'Tap'} ${key}" clickable="true" enabled="true"/>`,
        )
        .join('') +
      '</hierarchy>'
    );
  }

  async function command() {
    commands++;
    if (scenario.delayMs) {
      await delay(scenario.delayMs);
    }
  }

  const driver = {
    async getPageSource() {
      await command();
      return source();
    },
    async getAppiumContext() {
      await command();
      return 'NATIVE_APP';
    },
    async findElements(strategy, selector) {
      await command();
      if (strategy !== 'xpath') {
        throw new Error('Expected XPath');
      }
      const doc = new DOMParser().parseFromString(source(), 'application/xml');
      return xpath.select(selector, doc).map((node) => {
        const control = controls.find((c) => 'id/' + c.key === node.getAttribute('resource-id'));
        return {ELEMENT: control.id};
      });
    },
    async elementClick(id) {
      await command();
      const control = controls.find((c) => c.id === id);
      if (!control || control.done) {
        throw new Error('Invalid or repeated click');
      }
      clicks.push(id);
      control.done = true;
      if (scenario.churn === 'reorder') {
        controls.reverse();
      }
      if (scenario.churn === 'replace' && clicks.length === 1) {
        controls[1].id = 'replacement-1';
      }
    },
  };

  const metrics = {
    name: 'matrix-fixture',
    version: '1',
    register(registry) {
      registry.addTool({
        name: 'fixture_configure',
        description: 'Reset the benchmark screen and counters',
        parameters: z.object({
          delayMs: z.number().int().min(0).max(100),
          churn: z.enum(['stable', 'reorder', 'replace']),
        }),
        execute: async (args) => {
          scenario = args;
          controls = Array.from({length: 8}, (_, key) => ({key, id: 'original-' + key, done: false}));
          clicks = [];
          commands = 0;
          return 'ready';
        },
      });
      registry.addTool({
        name: 'fixture_stats',
        description: 'Read the observed backend commands and clicked element IDs',
        parameters: z.object({}),
        execute: async () => JSON.stringify({commands, clicks}),
      });
    },
  };
  return {driver, metrics};
}
