import {expect, test} from '@jest/globals';

import {selectAgentTools} from '../experimental/agent-tools.js';

test('each turn selects from the original catalog, preserving order, definitions and host restrictions', () => {
  const catalog = Object.freeze([
    {name: 'appium_agent_snapshot'},
    {name: 'appium_alert'},
    {name: 'appium_gesture'},
    {name: 'select_device'},
  ]);
  const [snapshot, alert, gesture, device] = catalog;
  expect(selectAgentTools(catalog, 'focused')).toEqual([snapshot, alert, gesture]);
  expect(selectAgentTools(catalog, 'interaction')).toEqual([snapshot, alert]);
  expect(selectAgentTools(catalog, 'refs')).toEqual([snapshot]);
  expect(selectAgentTools(catalog, 'off')).toEqual([alert, gesture, device]);
  expect(selectAgentTools(catalog, 'interaction')[0]).toBe(snapshot);
});
