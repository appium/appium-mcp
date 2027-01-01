import assert from 'node:assert/strict';
import {test} from 'node:test';

import {evidence} from './codex-turn.mjs';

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

await test('verified taps require the same snapshot, ref and unique selector', () => {
  const before = call('snapshot', {}, {snapshot: 's1', target: {...match, ref: 1}});
  const run = (snapshot, ref, target) => {
    const action = call(
      'actions',
      {snapshot, includeLocator: 'verified', steps: [{action: 'tap', ref}]},
      {completed: 1, tapLocators: [target]},
    );
    return evidence({calls: [before, action, after]}, undefined, ([, label]) => label === 'Search');
  };
  assert.deepEqual(run('s1', 1, match), locator);
  assert.throws(() => run('s2', 1, match));
  assert.throws(() => run('s1', 0, match));
  assert.throws(() => run('s1', 1, {...match, unique: false, sameElement: null}));
  assert.throws(() => run('s1', 1, {...match, locator: old}));
});
