import {expect, test} from '@jest/globals';

import {selectAgentTools} from '../experimental/agent-tools.js';

test('each turn selects from the original catalog, preserving order, definitions and host restrictions', () => {
  const catalog = Object.freeze([
    {name: 'appium_agent_snapshot'},
    {name: 'appium_agent_type'},
    {name: 'appium_alert'},
    {name: 'appium_gesture'},
    {name: 'appium_perform_actions'},
    {name: 'select_device'},
  ]);
  const [snapshot, typing, alert, gesture, performActions, device] = catalog;
  expect(selectAgentTools(catalog, 'focused')).toEqual([snapshot, typing, alert, gesture, performActions]);
  expect(selectAgentTools(catalog, 'refs')).toEqual([snapshot]);
  expect(selectAgentTools(catalog, 'off')).toEqual([alert, gesture, performActions, device]);
  expect(selectAgentTools(catalog, 'refs')[0]).toBe(snapshot);
});

test.each(['auto', 'interaction', 'unknown'])('the client rejects unsupported mode %s', (mode) => {
  expect(() => selectAgentTools([], mode as never)).toThrow('Unknown agent mode');
});
