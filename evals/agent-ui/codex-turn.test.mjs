import assert from 'node:assert/strict';
import {test} from 'node:test';

import {evidence, tapEvidence} from './codex-turn.mjs';

const old = {strategy: 'accessibility id', selector: 'Back'};
const locator = {...old, selector: 'Zurück'};
const match = {locator, unique: true, sameElement: true};
function call(tool, args, payload) {
  return {
    server: 'appium',
    tool: 'appium_agent_' + tool,
    status: 'completed',
    arguments: args,
    result: {content: [{text: JSON.stringify(payload)}]},
  };
}
const check = call('snapshot', {compareLocator: old}, {target: {...match, previousMatch: 'missing'}});
const tap = call('actions', {steps: [{action: 'tap'}]}, {completed: 1, tapLocators: [match]});
const after = call('snapshot', {}, {rows: [['LinearLayout', 'Search']]});
const verify = (...calls) => evidence({calls}, old, ([, label]) => label === 'Search');
await test('requires old selector comparison before one verified tap and result after it', () => {
  assert.deepEqual(verify(check, tap, after), locator);
  assert.throws(() => verify(tap, check, after));
  assert.throws(() => verify(check, tap, tap, after));
  assert.throws(() => verify(after, check, tap));
  assert.throws(() => verify({...check, arguments: {compareLocator: locator}}, tap, after));
  assert.throws(() => verify(check, {...tap, arguments: {steps: [{action: 'type'}]}}, after));
});

await test('a changed outcome requires a positive identity check on the old selector', () => {
  const same = call('snapshot', {compareLocator: locator}, {target: {...match, previousMatch: 'same'}});
  const outcome = ([, label]) => label === 'Search';
  const regression = (before) => evidence({calls: [before, tap, after]}, locator, outcome, 'same');
  assert.deepEqual(regression(same), locator);
  for (const previousMatch of ['unknown', 'missing', 'different']) {
    assert.throws(() => regression(call('snapshot', {compareLocator: locator}, {target: {...match, previousMatch}})));
  }
});

await test('an ambiguous dispatch does not authorize a standalone locator', () => {
  const ambiguous = call(
    'actions',
    {snapshot: 's1', steps: [{action: 'tap', ref: 0}]},
    {
      completed: 1,
      tapLocators: [{locator, unique: false, sameElement: null}],
    },
  );
  const calls = [check, ambiguous, after];
  const observed = tapEvidence(calls, ([, label]) => label === 'Search');
  assert.equal(observed.target.unique, false);
  assert.deepEqual(observed.beforeTap, [check]);
  assert.throws(() => verify(...calls));
});
